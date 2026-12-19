import sys, os
sys.path.insert(0, os.path.join(os.path.dirname(__file__), '..'))

import unittest
from unittest.mock import MagicMock
from Integration.mongodb_handler import MongoDBHandler


def _handler():
    h = MongoDBHandler.__new__(MongoDBHandler)
    h.client = MagicMock()
    h.collection = MagicMock()
    return h


def _doc(**kw):
    d = {"url": "https://www.oevw.at/a", "source": "genossenschaft",
         "source_enum": "genossenschaft", "is_genossenschaft": True,
         "bezirk": "1100", "rooms": 3, "area_m2": 70.0,
         "price_total": None, "coop_source": "bautraeger_direct",
         "bautraeger": "ÖVW",
         # address required for compute_xsrc_fingerprint() to produce a key
         # (returns None without it) so the xsrc find_one is exercised.
         "address": "Musterstraße 1, 1100 Wien"}
    d.update(kw)
    return d


class TestUpsertCoopListing(unittest.TestCase):
    def test_gesiba_object_upgrades_the_address_without_resetting_delivery(self):
        h = _handler()
        existing = _doc(url="https://mygewo.at/angebot/old", address="1100 Wien",
                        builder_url="https://gesiba.at/wohnung?objektnummer=010001418110016",
                        _id=42, sent_to_telegram=True)
        better = _doc(url="https://mygewo.at/angebot/better",
                      builder_url="https://www.gesiba.at/wohnung-010001418110016")
        h.collection.find_one.side_effect = [existing, None]
        self.assertEqual(h.upsert_coop_listing(better), "updated")
        row = h.collection.replace_one.call_args.args[1]
        self.assertEqual(row["_id"], 42)
        self.assertTrue(row["sent_to_telegram"])
        self.assertEqual(row["address"], better["address"])
        self.assertEqual(row["content_fingerprint_xsrc"], "gesiba:010001418110016")

        # A later feed can drop the street while still reporting a new rent.
        h.collection.find_one.side_effect = None
        h.collection.find_one.return_value = row
        self.assertEqual(h.upsert_coop_listing(dict(better, address="1100 Wien", price_total=920)), "updated")
        refreshed = h.collection.replace_one.call_args.args[1]
        self.assertEqual(refreshed["address"], better["address"])
        self.assertEqual(refreshed["price_total"], 920)

        # The addressed URL disappears. Only the postcode-only alias is re-advertised.
        refreshed.update(listing_status="taken", taken_at=1700000000, coordinate_source="exact",
                         coordinates={"lat": 48.16, "lon": 16.37})
        alias = _doc(url=existing["url"], builder_url=existing["builder_url"], address="1100 Wien",
                     price_total=945, processed_at=1700000100)
        # Neither the alias nor the new provider key exists on a pre-upgrade inventory.
        refreshed["content_fingerprint_xsrc"] = "old-address-based-fingerprint"
        h.collection.find_one.side_effect = [None, None, None]
        h.collection.find.return_value = [refreshed]
        self.assertEqual(h.upsert_coop_listing(alias), "updated")
        current = h.collection.replace_one.call_args.args[1]
        for field in ("_id", "address", "coordinates", "coordinate_source", "sent_to_telegram"):
            self.assertEqual(current[field], refreshed[field])
        self.assertEqual(current["url"], alias["url"])
        self.assertEqual(current["content_fingerprint_xsrc"], "gesiba:010001418110016")
        self.assertEqual(current["price_total"], 945)
        self.assertEqual(current["listing_status"], "active")

    def test_inserts_new_listing_without_price(self):
        h = _handler()
        h.collection.find_one.return_value = None       # no xsrc, no url, no fp match
        status = h.upsert_coop_listing(_doc())
        self.assertEqual(status, "inserted")
        h.collection.insert_one.assert_called_once()

    def test_update_preserves_send_state(self):
        h = _handler()
        # first find_one (xsrc) -> None; second (by url) -> existing sent doc
        h.collection.find_one.side_effect = [
            None,
            {"_id": 42, "url": "https://www.oevw.at/a",
             "sent_to_telegram": True, "sent_to_telegram_at": 111.0},
        ]
        status = h.upsert_coop_listing(_doc())
        self.assertEqual(status, "updated")
        replaced = h.collection.replace_one.call_args[0][1]
        self.assertTrue(replaced["sent_to_telegram"])           # not reset!
        self.assertEqual(replaced["sent_to_telegram_at"], 111.0)
        self.assertEqual(replaced["_id"], 42)

    def test_update_preserves_image_probe_version(self):
        h = _handler()
        h.collection.find_one.side_effect = [
            None,
            {"_id": 42, "url": "https://www.oevw.at/a",
             "image_probe_v": 2, "image_url": "https://cdn.example/a.jpg"},
        ]

        status = h.upsert_coop_listing(_doc(image_url="https://cdn.example/a.jpg"))

        self.assertEqual(status, "updated")
        replaced = h.collection.replace_one.call_args[0][1]
        self.assertEqual(replaced["image_probe_v"], 2)

    def test_buyable_flag_persists_on_insert(self):
        # The dashboard's rentals-only view requires buyable:false to be stored.
        h = _handler()
        h.collection.find_one.return_value = None
        h.upsert_coop_listing(_doc(buyable=False))
        inserted = h.collection.insert_one.call_args[0][0]
        self.assertIs(inserted["buyable"], False)

    def test_buyable_flag_persists_on_xsrc_migration(self):
        # A mygewo rental (buyable:false) that matches an existing Willhaben row must
        # carry the rental flag onto it, else the buyable:false filter would hide it.
        h = _handler()
        h.collection.find_one.return_value = {
            "_id": 7, "url": "https://willhaben.at/x", "coop_source": "willhaben"}
        status = h.upsert_coop_listing(_doc(buyable=False))
        self.assertEqual(status, "updated")
        replaced = h.collection.replace_one.call_args[0][1]
        self.assertIs(replaced["buyable"], False)
        self.assertEqual(replaced["coop_source"], "bautraeger_direct")
        self.assertEqual(replaced["_id"], 7)

    def test_xsrc_migration_refreshes_all_fields_and_keeps_send_state(self):
        # The migration used to $set only 4 fields, so rent/area/features stayed
        # frozen at the Willhaben values forever. It must replace wholesale —
        # while still carrying send-state so no re-spam.
        h = _handler()
        h.collection.find_one.return_value = {
            "_id": 7, "url": "https://willhaben.at/x", "coop_source": "willhaben",
            "area_m2": 55.0, "price_total": 999.0, "sent_to_telegram": True,
            "sent_to_telegram_at": 111.0, "builder_url": "https://oevw.at/old"}
        status = h.upsert_coop_listing(_doc(area_m2=70.0, buyable=False))
        self.assertEqual(status, "updated")
        replaced = h.collection.replace_one.call_args[0][1]
        self.assertEqual(replaced["area_m2"], 70.0)             # fresh, not 55
        self.assertEqual(replaced["url"], "https://www.oevw.at/a")
        self.assertTrue(replaced["sent_to_telegram"])            # not reset!
        self.assertEqual(replaced["sent_to_telegram_at"], 111.0)
        self.assertEqual(replaced["builder_url"], "https://oevw.at/old")  # kept

    def test_xsrc_match_from_willhaben_never_downgrades_a_direct_row(self):
        h = _handler()
        h.collection.find_one.return_value = {
            "_id": 8, "url": "https://oevw.at/a", "coop_source": "bautraeger_direct"}
        status = h.upsert_coop_listing(
            _doc(url="https://willhaben.at/y", coop_source="willhaben"))
        self.assertEqual(status, "duplicate")
        h.collection.replace_one.assert_not_called()

    def test_rejects_invalid_by_price_per_m2(self):
        h = _handler()
        # Co-op RENTALS are exempt from the purchase €/m² floor (see
        # is_valid_listing_data), so this must be a buyable unit — an actual
        # purchase — to still exercise the floor.
        # price_per_m2 = 10,000,000 — above any realistic GLOBAL_VALIDATION
        # max (robust regardless of the exact min, which could be 0).
        status = h.upsert_coop_listing(_doc(price_total=10_000_000.0, area_m2=1.0, buyable=True))
        self.assertEqual(status, "invalid")
        h.collection.insert_one.assert_not_called()

    def test_persists_private_transfer_monthly_rent(self):
        h = _handler()
        h.collection.find_one.return_value = None

        status = h.upsert_coop_listing(_doc(
            coop_source="willhaben",
            coop_kind="private_transfer",
            price_total=720.0,
            area_m2=60.0,
        ))

        self.assertEqual(status, "inserted")
        h.collection.insert_one.assert_called_once()


if __name__ == '__main__':
    unittest.main()
