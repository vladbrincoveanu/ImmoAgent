"""Flats that share a builder, address, rounded area and room count stay separate.

Links, areas and rents are the shape mygewo publishes for one large building."""
import os
import sys
from contextlib import ExitStack
from datetime import datetime, timedelta, timezone
from unittest.mock import patch
from uuid import uuid4

import pytest
from bson import Decimal128, Int64, Regex

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

import coop_worker
import run_coop
from Application.alert_dispatcher import build_message
from Application.coop_units import distinct_units, same_unit, unit_link
from Application.helpers.listing_validator import compute_unit_key, compute_xsrc_fingerprint
from Application.helpers.url_hash import url_hash
from Domain.listing import Listing
from Domain.sources import Source
from Integration.mongodb_handler import MongoDBHandler
from scripts.seed_coop_channel_ledger import seed_dedup_key

BUILDER = "https://familienwohnbau.at/de/immobilie/zu-hause-direkt-an-der-u3-miete-"
CHAT, OWNER = "-1001mygewo", "owner@example.at"
UNITS = [("26d4cae3", 66.12, 1416.09), ("0620a6d1", 65.95, 1503.51), ("d0f6d97a", 65.95, 1468.54),
         ("f72e03a9", 65.95, 1520.99), ("cfb836ce", 66.12, 1468.54)]


def flat(number, area=65.95, rent=1468.54, offer=None, **kw):
    """`offer` is the mygewo page. Only the first results page provides it."""
    link = BUILDER + number
    return Listing(**{**dict(
        url=f"https://mygewo.at/genossenschaftswohnungen/angebot/{offer}" if offer else link,
        source=Source.GENOSSENSCHAFT, title="Simmeringer Hauptstraße 153-155 – 3 Zimmer · 66 m²",
        is_genossenschaft=True, coop_source="bautraeger_direct", coop_kind="mygewo", buyable=False,
        bautraeger="Familienwohnbau", address="Simmeringer Hauptstraße 153-155, 1110 Wien",
        bezirk="1110", rooms=3.0, area_m2=area, price_total=rent, builder_url=link, image_url=""), **kw})


def building():
    return [flat(number, area, rent) for number, area, rent in UNITS]


@pytest.fixture
def mongo():
    uri = os.environ.get("MONGODB_URI")
    if not uri:
        pytest.skip("MONGODB_URI is required for the MongoDB integration test")
    name = f"immo_ci_units_{uuid4().hex}"
    handler = MongoDBHandler(uri=uri, db_name=name)
    # The paid owner alert defines the channel. The free one is a private co-op alert.
    handler.db.mcp_seats.insert_one({
        "reservation": "paid", "state": "active", "paid_until": datetime.now(timezone.utc) + timedelta(days=1)})
    handler.db.alert_subscriptions.insert_many([
        {"_id": "owner", "kind": "keyword", "keyword": "", "email": OWNER, "confirmed": True,
         "pro_reservation": "paid"},
        {"_id": "alert", "kind": "mygewo", "email": "renter@example.at", "confirmed": True, "free": True,
         "telegram_chat_id": "-100"}])
    yield handler
    handler.client.drop_database(name)
    handler.client.close()


def poll(handler, listings, worker=False):
    """One real poll, or one pass of the long-running worker. Returns the rents sent to the alert and to the channel."""
    alerts, channel = [], []
    with ExitStack() as stack:
        for target, value in {
            "run_coop.MongoDBHandler": lambda: handler,
            "run_coop.load_address_index": lambda: None,
            "run_coop.poll_source": lambda *a, **k: listings,
            "run_coop.coop.crawl_mygewo": lambda states: (listings, True),
            "run_coop.route": lambda kind: CHAT if kind == "mygewo" else None,
            "run_coop.validate_url": lambda url: True,
            "Application.alert_dispatcher.validate_url": lambda url: True,
            "Application.alert_dispatcher._default_telegram":
                lambda token: lambda chat, message: alerts.append(message) or True,
            "Application.alert_email.send_alert_email": lambda *a, **k: True,
            "Integration.mongodb_handler.MongoDBHandler.close": lambda self: None,
        }.items():
            stack.enter_context(patch(target, value))
        stack.enter_context(patch.dict(run_coop.coop.SOURCES, {"MYGEWO": {"states": "28_"}}, clear=True))
        stack.enter_context(patch.dict(os.environ, {
            "TELEGRAM_MAIN_BOT_TOKEN": "t", "WILLHABEN_PRIVATE_COOP": "0",
            run_coop.CHANNEL_OWNERS_ENV: OWNER}))
        bot = stack.enter_context(patch("run_coop.TelegramBot"))
        bot.return_value.send_message.side_effect = lambda text: channel.append(text) or True
        if worker:
            coop_worker.Feed(handler).mygewo()
        else:
            assert run_coop.run() == 0
    return len(alerts), len(channel)


def rows(handler):
    return list(handler.collection.find({}, {"_id": 0, "url": 1, "price_total": 1}))


@pytest.mark.integration
@pytest.mark.parametrize("worker", [False, True])
def test_every_flat_in_a_building_is_saved_and_alerted_once(mongo, worker):
    assert poll(mongo, building(), worker) == (5, 5)
    assert {row["url"] for row in rows(mongo)} == {unit.url for unit in building()}
    assert poll(mongo, building(), worker) == (0, 0)


@pytest.mark.integration
def test_the_same_flat_is_recognised_under_a_new_url_and_rent(mongo):
    # A flat moves from its mygewo page to its builder link as newer ads push it off page one.
    assert poll(mongo, [flat("26d4cae3", offer="a"), flat("0620a6d1", offer="b")]) == (2, 2)
    moved = [flat("26d4cae3", rent=1480.0), flat("0620a6d1/", rent=1510.0)]
    assert poll(mongo, moved) == (0, 0)
    assert len(rows(mongo)) == 2
    # The rent of a flat that keeps its URL is refreshed in place.
    assert poll(mongo, [flat("26d4cae3", offer="a", rent=1490.0)]) == (0, 0)
    assert 1490.0 in [row["price_total"] for row in rows(mongo)]
    assert len(rows(mongo)) == 2


@pytest.mark.integration
def test_claims_made_before_the_upgrade_hold_only_for_the_flat_they_were_sent_for(mongo):
    """No migration: the old rows carry the shared key, and the ledgers were keyed on it."""
    sent, dropped, alerted_only = flat("26d4cae3", offer="a"), flat("0620a6d1"), flat("d0f6d97a")
    shared = compute_xsrc_fingerprint(sent)
    mongo.collection.insert_one({**run_coop._to_doc(sent), "content_fingerprint": "old",
                                 "content_fingerprint_xsrc": shared, "listing_status": "active"})
    for alert, unit in (("alert", sent), ("other", alerted_only)):
        mongo.db.alert_deliveries.insert_one({
            "alert_id": alert, "url_hash": shared, "status": "sent", "message": build_message(unit, False)})
    mongo.db.coop_channel_sends.insert_one({
        "chat_id": CHAT, "dedup_key": shared, "url": sent.url, "sent": True})

    def claim(alert, unit):
        key = compute_unit_key(unit)
        return mongo.claim_delivery(alert, key, "-100", "m", delivery_fingerprint=key,
                                    legacy_delivery_url_hash=url_hash(unit.url), unit=unit)

    # The dropped flat was alerted to somebody else although it was never saved.
    assert claim("other", alerted_only) is False
    assert claim("other", dropped) is True
    # The known flat now arrives under its builder link, next to the one that was dropped.
    assert poll(mongo, [flat("26d4cae3"), dropped]) == (1, 1)
    assert {row["url"] for row in rows(mongo)} == {sent.url, dropped.url}
    assert poll(mongo, [flat("26d4cae3"), dropped]) == (0, 0)


@pytest.mark.integration
def test_a_willhaben_copy_still_merges_with_the_builder_offer(mongo):
    copy = dict(url="https://www.willhaben.at/iad/immobilien/d/mietwohnungen/wien/flat-1/",
                source=Source.WILLHABEN, coop_source="willhaben", coop_kind=None, builder_url=None, price_total=None)
    ad = flat("x", **copy)  # Rents below the purchase price floor are refused, so it has none.
    assert compute_unit_key(ad) == compute_xsrc_fingerprint(flat("26d4cae3"))
    assert mongo.upsert_coop_listing(run_coop._to_doc(ad)) == "inserted"
    # The builder offer takes over the row. Its neighbour gets its own.
    assert mongo.upsert_coop_listing(run_coop._to_doc(flat("26d4cae3"))) == "updated"
    assert mongo.upsert_coop_listing(run_coop._to_doc(flat("0620a6d1"))) == "inserted"
    assert mongo.upsert_coop_listing(run_coop._to_doc(ad)) == "duplicate"
    assert {row["url"] for row in rows(mongo)} == {BUILDER + "26d4cae3", BUILDER + "0620a6d1"}
    # Whoever is told about the builder offer is not told again about the copy.
    def claims(who, *units):
        return [(mongo.claim_channel_send(who, compute_unit_key(unit), unit.url, unit=unit),
                 mongo.claim_delivery(who, compute_unit_key(unit), "-100", build_message(unit, False),
                                      delivery_fingerprint=compute_unit_key(unit), unit=unit)) for unit in units]

    assert claims("offer first", flat("26d4cae3"), ad) == [(True, True), (False, False)]
    # The same holds the other way round, while the Willhaben ad is the saved row.
    mongo.collection.delete_many({})
    mongo.upsert_coop_listing(run_coop._to_doc(ad))
    assert claims("copy first", ad, flat("26d4cae3")) == [(True, True), (False, False)]


def refresh(handler, listings, singles):
    """Poll known flats and record which of them needed the one-by-one path."""
    single = handler.upsert_coop_listing
    with patch.object(handler, "upsert_coop_listing",
                      side_effect=lambda unit: singles.append(unit["url"]) or single(unit)):
        assert poll(handler, listings) == (0, 0)
    return {row["url"]: row for row in handler.collection.find()}


@pytest.mark.integration
def test_known_flats_are_refreshed_in_one_group(mongo):
    poll(mongo, building())
    first = building()[0].url
    mongo.collection.update_one({"url": first}, {"$set": {"sent_to_telegram_at": 5.0, "deposit_eur": 900}})
    higher = [flat(number, area, rent + 10 if number == UNITS[1][0] else rent) for number, area, rent in UNITS]
    singles = []
    stored = refresh(mongo, higher, singles)
    assert singles == []
    # Five flats share one group key. Each keeps its own row, rent and state.
    assert {url: row["price_total"] for url, row in stored.items()} == {unit.url: unit.price_total for unit in higher}
    assert [old["price_total"] for old in stored[higher[1].url]["price_history"]] == [UNITS[1][2]]
    assert (stored[first]["sent_to_telegram"], stored[first]["sent_to_telegram_at"], stored[first]["deposit_eur"]) == (
        True, 5.0, 900)


@pytest.mark.integration
def test_one_refused_flat_does_not_stop_the_group(mongo, caplog):
    poll(mongo, building())
    mongo.db.command("collMod", "listings", validator={"builder_url": {"$ne": BUILDER + UNITS[2][0]}})
    singles = []
    stored = refresh(mongo, [flat(number, area, rent + 1) for number, area, rent in UNITS], singles)
    assert singles == [BUILDER + UNITS[2][0]]
    for number, _, rent in UNITS:
        row = stored[BUILDER + number]
        refused = number == UNITS[2][0]
        assert row["price_total"] == (rent if refused else rent + 1)
        assert [old["price_total"] for old in row.get("price_history") or []] == ([] if refused else [rent])
        assert row["sent_to_telegram"] is True
    assert "1 of 5 co-op units could not be saved" in caplog.text


@pytest.mark.integration
@pytest.mark.parametrize("change", [
    {"telegram_delivery": {"coop": {"state": "sent"}}}, {"image_probe_v": 9}, {"deposit_eur": 900},
    {"price_history": [{"price_total": 1.0}]}, {"listing_status": "taken", "offline_reason": "removed"}])
def test_a_write_during_the_poll_is_kept(mongo, change):
    poll(mongo, building())
    url = building()[0].url
    read = mongo.get_listings_by_urls

    def read_then_change(urls):
        stored = read(urls)
        mongo.collection.update_one({"url": url}, {"$set": change})
        return stored

    singles = []
    with patch.object(mongo, "get_listings_by_urls", side_effect=read_then_change):
        stored = refresh(mongo, building(), singles)
    assert singles == [url]
    assert {key: stored[url][key] for key in change} == change


@pytest.mark.integration
@pytest.mark.parametrize("value", [
    float("nan"), -0.0, Int64(5), 2 ** 40, Decimal128("1.10"), datetime(2026, 1, 2, 3, 4, 5, 678912), "$price_total", None,
    {"$price": "$$ROOT", "a.b": 1}, {"b": 1, "a": [{"d": 1, "c": 2.0}, []]}, Regex("^a", "i"), "ß" * 100_000],
    ids=lambda value: type(value).__name__)
def test_every_stored_value_can_be_refreshed(mongo, value):
    """The exact match on the stored document must never lock a flat out of later refreshes."""
    poll(mongo, building())
    mongo.collection.update_many({}, [{"$set": {"telegram_delivery": {"$literal": {"coop": value}}}}])
    higher = [flat(number, area, rent + 1) for number, area, rent in UNITS]
    singles = []
    assert {row["price_total"] for row in refresh(mongo, higher, singles).values()} == {unit.price_total for unit in higher}
    assert singles == []
    assert mongo.upsert_coop_listing(run_coop._to_doc(building()[0])) == "updated"


@pytest.mark.integration
def test_a_send_during_a_single_refresh_is_kept(mongo):
    poll(mongo, building())
    unit = building()[0]
    build = mongo._coop_replacement

    def send_then_build(existing, listing, **kw):
        mongo.collection.update_one({"url": unit.url}, {"$set": {"telegram_delivery": {"coop": {"state": "sent"}}}})
        return build(existing, listing, **kw)

    with patch.object(mongo, "_coop_replacement", side_effect=send_then_build):
        assert mongo.upsert_coop_listing(run_coop._to_doc(unit)) == "duplicate"
    assert mongo.collection.find_one({"url": unit.url})["telegram_delivery"] == {"coop": {"state": "sent"}}


@pytest.mark.integration
def test_the_daily_scan_saves_every_flat_too(mongo):
    from Application.main import save_listings_to_mongodb
    for expected in (5, 0):
        assert save_listings_to_mongodb(
            building(), mongo_uri=os.environ["MONGODB_URI"], db_name=mongo.db.name, raise_on_error=True) == expected
    assert len(rows(mongo)) == 5


def test_a_unit_key_needs_a_builder_link_and_ignores_its_spelling():
    first, second = flat("26d4cae3"), flat("0620a6d1")
    assert compute_xsrc_fingerprint(first) == compute_xsrc_fingerprint(second)
    assert compute_unit_key(first) != compute_unit_key(second)
    respelled = flat("26d4cae3", builder_url="http://www.FAMILIENWOHNBAU.at/" + first.url.split("/", 3)[3] + "/#top")
    assert compute_unit_key(respelled) == compute_unit_key(first)
    # Without a link the flats cannot be told apart, so they keep the shared key.
    unknown = flat("26d4cae3", offer="a", builder_url="")
    assert unit_link(unknown) is None
    assert compute_unit_key(unknown) == compute_xsrc_fingerprint(first)
    assert same_unit(vars(unknown), second)


def test_a_broadcast_keeps_neighbours_and_drops_the_willhaben_copy():
    copy = flat("x", url="https://www.willhaben.at/flat-1", coop_source="willhaben", builder_url=None)
    units = building()
    assert distinct_units([copy, *units, flat("26d4cae3", offer="a")], compute_xsrc_fingerprint) == units
    assert distinct_units([copy], compute_xsrc_fingerprint) == [copy]


def test_the_seed_script_and_the_poll_agree_on_every_key():
    for unit in building():
        stored = dict(vars(unit), content_fingerprint_xsrc=compute_xsrc_fingerprint(unit))
        assert seed_dedup_key(stored) == run_coop.channel_dedup_key(unit)
        assert seed_dedup_key(dict(vars(unit))) == run_coop.channel_dedup_key(unit)
