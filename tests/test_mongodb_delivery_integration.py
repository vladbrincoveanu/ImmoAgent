"""Integration coverage for the MongoDB-backed delivery claim."""

from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
import os
import time
from types import SimpleNamespace
from unittest.mock import patch
from uuid import uuid4

import pytest
from pymongo.errors import PyMongoError

from Application import main
from Application.scraping.energy_certificate import Certificate
from Domain.listing import Listing
from Domain.location import Coordinates
from Domain.sources import Source
from Integration.mongodb_handler import MongoDBHandler, availability_fields


@pytest.mark.integration
def test_delivery_claim_is_atomic_against_mongodb():
    """A unique delivery index must allow exactly one concurrent claimant."""
    uri = os.environ.get("MONGODB_URI")
    if not uri:
        pytest.skip("MONGODB_URI is required for the MongoDB integration test")

    database = f"immo_ci_delivery_{uuid4().hex}"
    handlers = [
        MongoDBHandler(uri=uri, db_name=database),
        MongoDBHandler(uri=uri, db_name=database),
    ]
    alert_id = f"ci-alert-{uuid4().hex}"
    url_hash = "ci-delivery-key"

    try:
        assert all(handler.ensure_delivery_index() for handler in handlers)

        def claim(handler: MongoDBHandler) -> bool:
            return handler.claim_delivery(
                alert_id,
                url_hash,
                chat_id="-1000000000000",
                message="CI integration claim",
            )

        with ThreadPoolExecutor(max_workers=2) as executor:
            claims = list(executor.map(claim, handlers))

        assert sorted(claims) == [False, True]
        rows = list(
            handlers[0].db["alert_deliveries"].find({"alert_id": alert_id})
        )
        assert len(rows) == 1
        assert rows[0]["url_hash"] == url_hash
    finally:
        for handler in handlers:
            if handler.client is not None:
                handler.client.drop_database(database)
            handler.close()


@pytest.mark.integration
def test_delivery_claim_handles_legacy_alias_upsert_against_mongodb():
    """The migration alias filter must both suppress and insert safely."""
    uri = os.environ.get("MONGODB_URI")
    if not uri:
        pytest.skip("MONGODB_URI is required for the MongoDB integration test")

    database = f"immo_ci_delivery_alias_{uuid4().hex}"
    handler = MongoDBHandler(uri=uri, db_name=database)
    legacy_alert_id = f"ci-legacy-alert-{uuid4().hex}"
    new_alert_id = f"ci-new-alert-{uuid4().hex}"
    fingerprint = f"ci-fingerprint-{uuid4().hex}"
    legacy_hash = f"ci-legacy-hash-{uuid4().hex}"

    try:
        assert handler.ensure_delivery_index()
        deliveries = handler.db["alert_deliveries"]
        deliveries.insert_one({
            "alert_id": legacy_alert_id,
            "url_hash": legacy_hash,
            "status": "sent",
        })

        assert handler.claim_delivery(
            legacy_alert_id,
            fingerprint,
            delivery_fingerprint=fingerprint,
            legacy_delivery_url_hash=legacy_hash,
        ) is False
        assert deliveries.count_documents({"alert_id": legacy_alert_id}) == 1

        assert handler.claim_delivery(
            new_alert_id,
            fingerprint,
            delivery_fingerprint=fingerprint,
            legacy_delivery_url_hash=legacy_hash,
        ) is True
        row = deliveries.find_one({"alert_id": new_alert_id}, {"_id": 0})
        assert row["url_hash"] == fingerprint
    finally:
        if handler.client is not None:
            handler.client.drop_database(database)
        handler.close()


@pytest.mark.integration
def test_pro_alerts_and_retries_require_the_same_live_reservation():
    from datetime import datetime, timedelta, timezone

    uri = os.environ.get("MONGODB_URI")
    if not uri:
        pytest.skip("MONGODB_URI is required for the MongoDB integration test")
    database = f"immo_ci_pro_alerts_{uuid4().hex}"
    handler = MongoDBHandler(uri=uri, db_name=database)
    now = datetime.now(timezone.utc)
    try:
        db = handler.db
        for member in ("paid", "expired", "suspended", "former", "legacy"):
            alert = {"_id": member, "kind": "mygewo", "email": "buyer@example.org", "confirmed": True}
            if member != "legacy":
                alert["pro_reservation"] = member
            db.alert_subscriptions.insert_one(alert)
            db.alert_deliveries.insert_one({"alert_id": member, "status": "pending",
                                            "created_at": now - timedelta(minutes=5)})
        for member in ("paid", "expired", "suspended"):
            db.mcp_seats.insert_one({"reservation": member,
                                     "state": "suspended" if member == "suspended" else "active",
                                     "paid_until": now + timedelta(days=-1 if member == "expired" else 1)})
        assert [x["_id"] for x in handler.get_active_alerts("mygewo")] == ["paid"]
        assert [x["_id"] for x in handler.get_alert_subscriptions("mygewo")] == ["paid"]
        assert [x["alert_id"] for x in handler.stale_pending_deliveries()] == ["paid"]
        db.mcp_seats.update_one({"reservation": "paid"}, {"$set": {"reservation": "new-occupant"}})
        assert not handler.get_active_alerts("mygewo")
        assert not handler.stale_pending_deliveries()
        assert db.alert_subscriptions.count_documents({}) == 5
    finally:
        handler.client.drop_database(database)
        handler.close()


@pytest.mark.integration
def test_queued_alert_mail_obeys_confirmation_and_paid_status():
    from datetime import datetime, timedelta, timezone
    from unittest.mock import patch
    from Application import waitlist_mail

    uri = os.environ.get("MONGODB_URI")
    if not uri:
        pytest.skip("MONGODB_URI is required for the MongoDB integration test")
    database = f"immo_ci_pro_mail_{uuid4().hex}"
    handler = MongoDBHandler(uri=uri, db_name=database)
    now = datetime.now(timezone.utc)
    try:
        db = handler.db
        job = {"status": "pending", "due": now, "attempts": 0}
        for member in ("paid", "expired"):
            db.mcp_seats.insert_one({"reservation": member, "state": "active",
                                     "paid_until": now + timedelta(days=1 if member == "paid" else -1)})
            db.alert_subscriptions.insert_one({
                "_id": member, "pro_reservation": member, "email": "buyer@example.org",
                "confirmed": False, "confirm_token": "a" * 48,
                "mail": {"confirmation": job, "probe": job},
            })
        with patch.object(waitlist_mail, "send") as send:
            waitlist_mail.drain(db.upgrade_requests, db.alert_subscriptions)
            waitlist_mail.drain(db.upgrade_requests, db.alert_subscriptions)
            send.assert_called_once()
            alert, channel = send.call_args.args
            assert (alert["_id"], channel) == ("paid", "confirmation")
            body = waitlist_mail.build_message(alert, channel, "sender@example.org").get_content()
            assert "/api/saved-searches/confirm?token=" + "a" * 48 in body
            db.alert_subscriptions.update_one({"_id": "paid"}, {"$set": {"confirmed": True}})
            waitlist_mail.drain(db.upgrade_requests, db.alert_subscriptions)
            assert send.call_count == 2
            alert, channel = send.call_args.args
            assert (alert["_id"], channel) == ("paid", "probe")
            assert "confirm_token" not in alert
            assert "token=" not in waitlist_mail.build_message(alert, channel, "sender@example.org").get_content()

            # A suspension after candidate selection must not deliver or use a retry.
            db.alert_subscriptions.update_one({"_id": "paid"}, {"$set": {"mail.probe": job}})
            db.mcp_seats.update_one({"reservation": "paid"}, {"$set": {"state": "suspended"}})
            assert waitlist_mail.deliver_one(db.alert_subscriptions, "probe", now, ["paid"])
            assert send.call_count == 2
            pending = db.alert_subscriptions.find_one({"_id": "paid"})["mail"]["probe"]
            assert pending["attempts"] == 0 and pending["status"] == "pending"
            assert "lease" not in pending
    finally:
        handler.client.drop_database(database)
        handler.close()


@pytest.mark.integration
def test_watched_homes_report_real_price_drops_and_removals_once():
    from datetime import datetime, timezone
    from unittest.mock import patch
    from bson import ObjectId
    from Application import waitlist_mail
    from Integration.mongodb_handler import WatchQueue, handle_fingerprint_match

    uri = os.environ.get("MONGODB_URI")
    if not uri:
        pytest.skip("MONGODB_URI is required for the MongoDB integration test")
    database = f"immo_ci_watch_{uuid4().hex}"
    handler = MongoDBHandler(uri=uri, db_name=database)
    try:
        db = handler.db
        flat, misread, rental, vat = ObjectId(), ObjectId(), ObjectId(), ObjectId()
        for _id, price, extra in ((flat, 420000, {}), (misread, 420000, {}), (rental, 900, {"is_genossenschaft": True}), (vat, 599400, {})):
            db.listings.insert_one({"_id": _id, "url": str(_id), "title": f"Flat\n{_id}", "price_total": price, "area_m2": 70,
                                    "processed_at": time.time(), **extra})
        db.web_accounts.insert_one({"_id": "ana", "email": "ana@example.org", "watching": [
            {"id": str(_id), "price": price, "since": datetime.now(timezone.utc)}
            for _id, price in ((flat, 420000), (misread, 420000), (rental, 900), (vat, 599400), (ObjectId(), 1))]})
        db.web_accounts.insert_one({"_id": "ben", "email": "ben@example.org"})

        def reprice(_id, price):
            row = db.listings.find_one({"_id": _id})
            db.listings.update_one({"_id": _id}, {"$set": handle_fingerprint_match(row, {**row, "price_total": price})})

        def seen(_id):
            return next((w for w in db.web_accounts.find_one({"_id": "ana"})["watching"] if w["id"] == str(_id)), None)

        with patch.object(waitlist_mail, "send") as send, patch.object(waitlist_mail, "validate_url", return_value=True):
            def run():
                send.reset_mock()
                waitlist_mail.deliver_watches(WatchQueue(db))
                return [waitlist_mail.build_message(*call.args, "sender@example.org") for call in send.call_args_list]

            assert run() == []
            # A rise moves the reference quietly. A corrected misreading leaves no earlier ask behind.
            reprice(flat, 430000)
            db.listings.update_one({"_id": misread}, {"$set": {"price_total": 390000}})
            reprice(rental, 850)
            reprice(vat, 499500)  # The same price without 20% VAT.
            assert run() == []
            assert seen(flat)["price"] == 430000 and seen(misread)["price"] == 390000 and seen(vat)["price"] == 499500

            reprice(flat, 399000)
            send.side_effect = OSError("mailbox offline")
            assert len(run()) == 1
            assert seen(flat)["price"] == 430000 and seen(flat)["attempts"] == 1
            send.side_effect = None
            assert run() == []  # The retry waits.
            db.web_accounts.update_one({"_id": "ana", "watching.id": str(flat)}, {"$set": {"watching.$.due": datetime(2020, 1, 1)}})
            mail, = run()
            assert str(mail["To"]) == "ana@example.org" and mail["Subject"] == f"Price drop: Flat {flat}"
            assert "from €430,000 to €399,000" in mail.get_content() and f"/dashboard/listings/{flat}" in mail.get_content()
            assert f"Original ad: {flat}" in mail.get_content()
            assert seen(flat)["price"] == 399000 and not {"due", "attempts"} & set(seen(flat))
            assert run() == []

            # Our page hides an ad unseen for a week, so the mail links only to the publisher.
            db.listings.update_one({"_id": flat}, {"$set": {"processed_at": time.time() - 8 * 86400}})
            reprice(flat, 389000)
            mail, = run()
            assert "/dashboard/listings/" not in mail.get_content() and f"Original ad: {flat}" in mail.get_content()

            db.listings.update_many({"_id": {"$in": [flat, rental]}}, {"$set": {"listing_status": "taken", "offline_reason": "removed"}})
            assert [mail["Subject"].split(":")[0] for mail in run()] == ["No longer advertised"] * 2
            assert seen(flat) is None and seen(rental) is None and seen(misread)
            assert run() == []
    finally:
        handler.client.drop_database(database)
        handler.close()


@pytest.fixture
def scan(monkeypatch):
    """Save through the real scan step, letting another job write between its lookup and its replace."""
    uri = os.environ.get("MONGODB_URI", "")
    if not uri.startswith(("mongodb://localhost:", "mongodb://127.0.0.1:")):
        pytest.skip("Requires local MongoDB")
    database = f"immo_ci_scan_{uuid4().hex}"
    handler = MongoDBHandler(uri=uri, db_name=database, maintain_indexes=False)
    handler.collection.create_index("url", unique=True)
    close, lookup, read = handler.close, handler.get_listings_by_urls, handler.collection.find_one
    monkeypatch.setattr(handler, "close", lambda: None)
    monkeypatch.setattr("Integration.mongodb_handler.MongoDBHandler", lambda **_: handler)

    def save(ads, during=None):
        """Return (new rows, live reads by URL)."""
        def looked_up(urls):
            rows = lookup(urls)
            if during:
                during()
            return rows

        with patch.object(handler, "get_listings_by_urls", side_effect=looked_up), \
                patch.object(handler.collection, "find_one", side_effect=read) as live:
            new = main.save_listings_to_mongodb(ads, raise_on_error=True)
            return new, sum(list(call.args[0]) == ["url"] for call in live.call_args_list)

    try:
        yield SimpleNamespace(db=handler, save=save)
    finally:
        handler.client.drop_database(database)
        close()


def scanned_home(url="https://www.willhaben.at/iad/immobilien/d/eigentumswohnung/wien/wien-1100-favoriten/home-123456789/", **fields):
    return Listing(url, Source.WILLHABEN, **{**dict(
        title="Home", bezirk="1100", price_total=400000, area_m2=80, rooms=3, energy_class="C",
        coordinates=Coordinates(48.17, 16.38), coordinate_source="publisher", processed_at=time.time()), **fields})


def scanned_rental():
    return scanned_home("https://fixture.invalid/coop", source_enum=Source.GENOSSENSCHAFT, is_genossenschaft=True,
                        coop_source="bautraeger_direct", builder_url="https://builder.invalid/1", price_total=720)


def saved_row(db, url):
    return next(db.collection.find({"url": url}))


def change_price(db, url, **fields):
    row = saved_row(db, url)
    history = [{"price_total": row["price_total"], "recorded_at": datetime(2026, 1, 1)}]
    assert db.correct_purchase_price(row, dict(price_total=390000, price_history=history, **fields))


def check_hwb(db, url):
    row = saved_row(db, url)
    assert db.record_hwb_check("willhaben", row, "verified", Certificate("B", 40.0, None))


def refresh_details(db, url):
    ad = scanned_home(url, purchase_description="Unbefristet vermietet")
    ad.validated_url = url
    assert db.refresh_purchase_details(saved_row(db, url), ad)


def without_times(value):
    if isinstance(value, dict):
        return {key: without_times(item) for key, item in value.items() if key != "_id"}
    if isinstance(value, list):
        return [without_times(item) for item in value]
    return type(value) if isinstance(value, datetime) or isinstance(value, float) and value > 1e9 else value


RACES = {
    "delivery claim": (scanned_home, lambda db, url: db.claim_listing_delivery(url, "print", claim_token="token"),
                       lambda row: row["telegram_delivery"]["vienna"]["claim_token"] == "token"),
    "sent marker": (scanned_home, lambda db, url: db.mark_sent(url),
                    lambda row: row["sent_to_telegram"] is True and row["sent_to_telegram_at"]),
    "daily price": (scanned_home, lambda db, url: change_price(db, url, price_checked_at=datetime.now(timezone.utc)),
                    lambda row: row["price_total"] == 390000 and row["price_checked_at"]),
    "price repair": (scanned_home, lambda db, url: change_price(db, url),
                     lambda row: [step["price_total"] for step in row["price_history"]] == [400000, 390000]),
    "withdrawal": (scanned_home, lambda db, url: db.record_availability(
                       [(saved_row(db, url), "removed", datetime.now(timezone.utc))]),
                   lambda row: row["listing_status"] == "taken" and row["url_is_valid"] is False),
    "detail refresh": (scanned_home, refresh_details,
                       lambda row: row["purchase_description"] == "Unbefristet vermietet"),
    "provider costs": (scanned_rental, lambda db, url: db.record_provider_costs(saved_row(db, url), {"deposit_eur": 900}),
                       lambda row: row["deposit_eur"] == 900 and row["provider_checked_at"]),
    # A scan replaces these with what the ad says now, whether the check ran long before it or during it.
    "hwb check": (scanned_home, check_hwb, lambda row: row["energy_class"] == "C"),
    "coordinates": (scanned_home, lambda db, url: db.update_listing_coordinates(url, {"coordinates": {"lat": 48.2, "lon": 16.4}}),
                    lambda row: row["coordinates"] == {"lat": 48.17, "lon": 16.38}),
}


@pytest.mark.integration
@pytest.mark.parametrize("race", RACES)
def test_write_during_a_scan_ends_like_one_made_before_it(scan, race):
    make, write, kept = RACES[race]
    ad = make()
    assert scan.save([ad])[0] == 1
    original = saved_row(scan.db, ad.url)
    if race == "hwb check":
        original.pop("hwb_class_verified")  # Only rows from before that field are checked.

    ends = []
    for during in (False, True):
        scan.db.collection.replace_one({"_id": original["_id"]}, original)
        if not during:
            write(scan.db, ad.url)
        ad.processed_at = time.time() - 1
        new, live_reads = scan.save([ad], during=(lambda: write(scan.db, ad.url)) if during else None)
        assert (new, live_reads) == (0, int(during))
        ends.append(scan.db.collection.find_one())
        assert kept(ends[-1])
    assert without_times(ends[0]) == without_times(ends[1])


@pytest.mark.integration
def test_scan_leaves_a_row_alone_when_it_changes_again_during_the_second_read(scan):
    ad = scanned_home()
    scan.save([ad])
    ad.title = "Renamed"

    def write():
        scan.db.collection.update_one({}, {"$set": {"hwb_checked_at": datetime(2026, 1, 1)}})
        find = scan.db.collection.find_one.side_effect

        def then_sent(*args, **kwargs):
            row = find(*args, **kwargs)
            scan.db.mark_sent(ad.url)
            return row
        scan.db.collection.find_one.side_effect = then_sent

    assert scan.save([ad], during=write) == (0, 1)
    assert main.scan_run["updated"] == 0
    row = saved_row(scan.db, ad.url)
    assert row["sent_to_telegram"] is True and row["title"] == "Home"


@pytest.mark.integration
@pytest.mark.parametrize("saved_before", [False, True])
def test_repeated_url_in_one_scan_updates_the_row_it_just_wrote(scan, saved_before):
    if saved_before:
        scan.save([scanned_home(price_total=410000)])
    first, second = scanned_home(), scanned_home(price_total=390000)
    new, live_reads = scan.save([first, second])
    assert new == (0 if saved_before else 1)
    assert live_reads == (1 if saved_before else 2)
    row, = scan.db.collection.find()
    assert row["price_total"] == 390000
    assert [step["price_total"] for step in row["price_history"]] == ([410000] if saved_before else []) + [400000]


@pytest.mark.integration
def test_home_inserted_by_another_job_during_the_lookup_is_refreshed_not_duplicated(scan):
    ad = scanned_home()

    def insert():
        assert scan.db.insert_listing(dict(vars(scanned_home(price_total=410000))))
        scan.db.mark_sent(ad.url)

    assert scan.save([ad], during=insert) == (0, 1)
    row, = scan.db.collection.find()
    assert row["price_total"] == 400000 and row["sent_to_telegram"] is True
    assert row["price_history"][0]["price_total"] == 410000


@pytest.mark.integration
def test_failed_lookup_reads_each_home_live_and_adds_none_twice(scan):
    ads = [scanned_home(f"https://fixture.invalid/{n}", unit_number=str(n)) for n in range(3)]
    scan.save(ads[:2])
    scan.db.collection.update_many({}, {"$set": {"sent_to_telegram": True}})
    find = scan.db.collection.find

    def fail_lookup(query, *args, **kwargs):
        if isinstance(query.get("url"), dict):
            raise PyMongoError("down")
        return find(query, *args, **kwargs)

    with patch.object(scan.db.collection, "find", side_effect=fail_lookup):
        assert scan.save(ads) == (1, 3)
    assert main.scan_run["updated"] == 2
    assert scan.db.collection.count_documents({}) == 3
    assert scan.db.collection.count_documents({"sent_to_telegram": True}) == 2


@pytest.mark.integration
def test_saved_homes_are_looked_up_25_at_a_time_and_only_new_ones_read_singly(scan):
    ads = [scanned_home(f"https://fixture.invalid/{n}", unit_number=str(n)) for n in range(31)]
    scan.save(ads[:30])
    with patch.object(scan.db.collection, "find", wraps=scan.db.collection.find) as find:
        assert scan.save(ads) == (1, 1)
    looked_up = [call.args[0].get("url") for call in find.call_args_list]
    assert [len(urls["$in"]) for urls in looked_up if isinstance(urls, dict)] == [25, 6]


@pytest.mark.integration
@pytest.mark.parametrize("hours_since_withdrawal,verified,status,relisted", [
    (-1, False, "taken", None),    # read before the withdrawal: skipped
    (-1, True, "taken", None),
    (1, False, "taken", None),     # seen in search only: refreshed, still withdrawn
    (1, True, "active", 1),
])
def test_withdrawn_home_reopens_only_after_a_later_verified_visit(scan, hours_since_withdrawal, verified, status, relisted):
    ad = scanned_home()
    scan.save([ad])
    withdrawn = datetime.now(timezone.utc) - timedelta(hours=2)
    scan.db.collection.update_one({}, {"$set": availability_fields("removed", withdrawn)})
    ad.title = "Seen again"
    ad.processed_at = (withdrawn + timedelta(hours=hours_since_withdrawal)).timestamp()
    ad.validated_url = ad.url if verified else None
    assert scan.save([ad]) == (0, 0)
    row = scan.db.collection.find_one()
    assert (row["listing_status"], row.get("times_relisted")) == (status, relisted)
    assert row["title"] == ("Seen again" if hours_since_withdrawal > 0 else "Home")


@pytest.mark.integration
def test_scan_older_than_the_verified_price_changes_nothing(scan):
    ad = scanned_home()
    scan.save([ad])
    change_price(scan.db, ad.url, price_checked_at=datetime.now(timezone.utc) + timedelta(seconds=5))
    before = scan.db.collection.find_one()
    assert scan.save([scanned_home(title="Queued scrape")]) == (0, 0)
    assert scan.db.collection.find_one() == before
