import logging
import os
import sys
from unittest.mock import MagicMock, patch

import pytest

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

from Application import main as main_module
from Integration import mongodb_handler as mongodb_handler_module
from Domain.listing import Listing
from Domain.sources import Source


@pytest.fixture
def direct_coop():
    handler = MagicMock()
    handler.get_listings_by_urls.return_value = {}
    collection = handler.collection
    collection.find_one.return_value = None
    collection.insert_one.return_value.inserted_id = "coop-1"

    listing = Listing(
        url="https://mygewo.at/angebot/coop-1",
        source=Source.GENOSSENSCHAFT,
        title="1100 Wien - 2 Zimmer",
        address="Musterstraße 1, 1100 Wien",
        bezirk="1100",
        price_total=720,
        area_m2=60,
        rooms=2,
        bautraeger="ÖVW",
        is_genossenschaft=True,
        coop_source="bautraeger_direct",
        buyable=False,
        builder_url="https://builder.example/coop-1",
    )

    with patch.object(mongodb_handler_module, "MongoDBHandler", return_value=handler), \
            patch.object(main_module, "geocode_listing", return_value={"coordinate_source": "none"}):
        yield listing, collection


def test_generic_save_serializes_coop_metadata_and_source_values(direct_coop):
    listing, collection = direct_coop
    assert main_module.save_listings_to_mongodb([listing], mongo_uri="mongodb://fake/") == 1

    stored = collection.insert_one.call_args.args[0]
    assert stored["source"] == "genossenschaft"
    assert stored["source_enum"] == "genossenschaft"
    assert stored["coop_source"] == "bautraeger_direct"
    assert stored["buyable"] is False
    assert stored["price_per_m2"] == 12


@pytest.mark.parametrize("source,matched,expected", [
    ("willhaben", 1, "Migrated cross-source co-op"),
    ("willhaben", 0, "Skipped co-op migration after a concurrent update"),
    ("bautraeger_direct", 0, "Skipping cross-source co-op duplicate"),
])
def test_cross_source_save_reports_only_successful_migrations(direct_coop, caplog, source, matched, expected):
    listing, collection = direct_coop
    collection.find_one.return_value = {
        "_id": "coop-1", "url": "https://example.org/previous", "coop_source": source,
        "first_scraped_at": 1_731_000_000, "sent_to_telegram": True,
    }
    collection.replace_one.return_value.matched_count = matched
    with caplog.at_level(logging.INFO):
        assert main_module.save_listings_to_mongodb([listing], mongo_uri="mongodb://fake/") == 0

    collection.insert_one.assert_not_called()
    assert expected in caplog.text
    assert f"0 new, {matched} updated" in caplog.text
    if source == "willhaben":
        assert "Skipping cross-source co-op duplicate" not in caplog.text
        replacement = collection.replace_one.call_args.args[1]
        assert replacement["first_scraped_at"] == 1_731_000_000
        assert replacement["sent_to_telegram"] is True
        assert replacement["url"] == listing.url
    else:
        collection.replace_one.assert_not_called()
