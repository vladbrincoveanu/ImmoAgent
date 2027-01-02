"""Integration coverage for the MongoDB-backed delivery claim."""

from concurrent.futures import ThreadPoolExecutor
import os
import time
from uuid import uuid4

import pytest

from Integration.mongodb_handler import MongoDBHandler


@pytest.mark.integration
def test_delivery_claim_is_atomic_against_mongodb():
    """A unique delivery index must allow exactly one concurrent claimant."""
    uri = os.environ.get("MONGODB_URI")
    if not uri or not uri.startswith(("mongodb://localhost:", "mongodb://127.0.0.1:")):
        pytest.skip("A local MONGODB_URI is required for the MongoDB integration test")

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
    if not uri or not uri.startswith(("mongodb://localhost:", "mongodb://127.0.0.1:")):
        pytest.skip("A local MONGODB_URI is required for the MongoDB integration test")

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
    if not uri or not uri.startswith(("mongodb://localhost:", "mongodb://127.0.0.1:")):
        pytest.skip("A local MONGODB_URI is required for the MongoDB integration test")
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
    if not uri or not uri.startswith(("mongodb://localhost:", "mongodb://127.0.0.1:")):
        pytest.skip("A local MONGODB_URI is required for the MongoDB integration test")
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
    if not uri or not uri.startswith(("mongodb://localhost:", "mongodb://127.0.0.1:")):
        pytest.skip("A local MONGODB_URI is required for the MongoDB integration test")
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


@pytest.mark.integration
def test_migration_checks_ledger_contents_and_indexes_even_with_equal_counts():
    from pymongo import MongoClient
    from deploy.vps.mongodb.migrate import verify

    uri = os.environ.get("MONGODB_URI")
    if not uri:
        pytest.skip("MONGODB_URI is required for the MongoDB integration test")
    with MongoClient(uri) as client:
        source, target = (client[f"immo_ci_copy_{uuid4().hex}"] for _ in range(2))
        try:
            for db in (source, target):
                db.listings.insert_one({"_id": 1})
                db.coop_channel_sends.insert_one({"_id": 2, "key": "sent"})
            source.coop_channel_sends.create_index("key", unique=True)
            with pytest.raises(SystemExit, match="coop_channel_sends"):
                verify(source, target)
            target.coop_channel_sends.create_index("key", unique=True)
            verify(source, target)
            target.coop_channel_sends.update_one({"_id": 2}, {"$set": {"key": "different"}})
            with pytest.raises(SystemExit, match="coop_channel_sends"):
                verify(source, target)
        finally:
            client.drop_database(source.name)
            client.drop_database(target.name)


@pytest.mark.integration
def test_coop_pages_read_only_coop_homes():
    uri = os.environ.get("MONGODB_URI")
    if not uri or not uri.startswith(("mongodb://localhost:", "mongodb://127.0.0.1:")):
        pytest.skip("A local MONGODB_URI is required for the MongoDB integration test")

    handler = MongoDBHandler(uri=uri, db_name=f"immo_ci_coop_{uuid4().hex}")
    try:
        homes = [{"url": f"https://example.test/{i}", "bezirk": "1100", "listing_status": "active"} for i in range(300)]
        for home in homes[:4]:
            home.update(is_genossenschaft=True, buyable=False)
        for home in homes[4:7]:
            home.update(is_genossenschaft=None, coop_kind="private_transfer")
        handler.collection.insert_many(homes)
        active = {"listing_status": {"$ne": "taken"}, "bezirk": {"$regex": r"^1\d{3}$"}}
        for query, count in (
            ({"is_genossenschaft": True, "coop_kind": {"$ne": "private_transfer"}, "buyable": False, **active}, 4),
            ({"coop_kind": "private_transfer", **active}, 3),
        ):
            stats = handler.collection.find(query).explain()["executionStats"]
            assert stats["nReturned"] == stats["totalDocsExamined"] == count
    finally:
        if handler.client is not None:
            handler.client.drop_database(handler.db.name)
            handler.client.close()
