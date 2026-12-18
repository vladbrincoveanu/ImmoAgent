#!/usr/bin/env python3
"""
Cleanup script for derStandard listing issues:
1. Hide derstandard listings with suspiciously low prices (likely "Preis auf Anfrage" parsed as Betriebskosten)
2. Add content_fingerprint field to all existing listings for future dedup
"""

import sys
import os
import time
import logging
import pymongo

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from Integration.mongodb_handler import MongoDBHandler, is_valid_listing_data
from Application.helpers.utils import load_config
from Application.helpers.listing_validator import compute_content_fingerprint

logging.basicConfig(level=logging.INFO, format='%(levelname)s: %(message)s')
logger = logging.getLogger(__name__)

ANFRAGE_KEYWORDS = [
    'preis auf anfrage', 'auf anfrage', 'price on request', 'on request',
    'preis nach vereinbarung', 'price by arrangement', 'nach vereinbarung',
    'preis n.v.', 'price n.v.', 'n.v.', 'n/a', 'na', 'tba', 'to be announced',
    'preis wird bekanntgegeben', 'price to be announced', 'wird bekanntgegeben'
]


def cleanup_price_on_request(mongo: MongoDBHandler) -> int:
    """Find derstandard listings with suspiciously low prices and hide them."""
    logger.info("=" * 60)
    logger.info("STEP 1: Cleanup 'Preis auf Anfrage' listings")
    logger.info("=" * 60)

    hidden = 0
    try:
        candidates = {
            "source_enum": {"$in": ["derstandard", "derStandard"]},
            "price_total": {"$lt": 10000},
            "listing_status": {"$ne": "taken"}, "url_is_valid": {"$ne": False},
            "is_genossenschaft": {"$ne": True}, "coop_kind": {"$ne": "private_transfer"},
            "coop_source": {"$ne": "bautraeger_direct"},
        }
        for listing in mongo.collection.find(candidates, {"price_total": 1, "area_m2": 1, "processed_at": 1}):
            # A total alone cannot distinguish a very small unit from a running cost
            # parsed as a purchase price. Apply the same range as the purchase feed.
            price = listing.get('price_total')
            if price < 1000 or not is_valid_listing_data(listing, require_purchase_fields=True)[0]:
                hidden += mongo.hide_invalid({
                    **candidates, "_id": listing["_id"], "price_total": price,
                    "area_m2": listing.get("area_m2"), "processed_at": listing.get("processed_at"),
                })

    except Exception as e:
        logger.error(f"Error during price cleanup: {e}")

    logger.info(f"Hidden {hidden} price-on-request / bad-price listings")
    return hidden


def add_fingerprints_to_existing(mongo: MongoDBHandler) -> int:
    """Add content_fingerprint to all existing listings that don't have one."""
    logger.info("=" * 60)
    logger.info("STEP 2: Add content_fingerprint to existing listings")
    logger.info("=" * 60)

    updated = 0
    try:
        listings = list(mongo.collection.find({"content_fingerprint": {"$exists": False}}))
        logger.info(f"Found {len(listings)} listings without content_fingerprint")

        for listing in listings:
            fingerprint = compute_content_fingerprint(listing)
            mongo.collection.update_one(
                {"_id": listing['_id']},
                {"$set": {"content_fingerprint": fingerprint}}
            )
            updated += 1

        logger.info(f"Added fingerprints to {updated} listings")

    except Exception as e:
        logger.error(f"Error adding fingerprints: {e}")

    return updated


MIGRATION_FLAG = "derstandard_cleanup_v1_run"
MIGRATION_COLLECTION = "migrations"


def is_migration_done(mongo: MongoDBHandler) -> bool:
    """Check if migration has already been run."""
    try:
        migrations_col = mongo.db[MIGRATION_COLLECTION]
        result = migrations_col.find_one({"_id": MIGRATION_FLAG})
        return result is not None
    except Exception:
        return False


def mark_migration_done(mongo: MongoDBHandler):
    """Mark migration as done so it won't run again."""
    try:
        migrations_col = mongo.db[MIGRATION_COLLECTION]
        migrations_col.insert_one({"_id": MIGRATION_FLAG, "run_at": time.time()})
    except pymongo.errors.DuplicateKeyError:
        pass
    except Exception as e:
        logger.warning(f"Could not mark migration as done: {e}")


def main():
    config = load_config()
    mongo_uri = os.getenv("MONGODB_URI") or config.get("mongodb_uri", "mongodb://localhost:27017/")

    mongo = MongoDBHandler(uri=mongo_uri)

    if mongo.collection is None:
        logger.error("Failed to connect to MongoDB. Exiting.")
        return

    logger.info("✅ Connected to MongoDB\n")

    if is_migration_done(mongo):
        logger.info("✅ Migration already run (found flag). Skipping.")
        logger.info("To re-run, delete the _migration_flag document first.")
        return

    hidden_pricing = cleanup_price_on_request(mongo)
    updated = add_fingerprints_to_existing(mongo)

    mark_migration_done(mongo)

    logger.info("\n" + "=" * 60)
    logger.info("CLEANUP SUMMARY")
    logger.info("=" * 60)
    logger.info(f"  Price-on-request listings hidden: {hidden_pricing}")
    logger.info(f"  Fingerprints added to existing:  {updated}")
    logger.info("=" * 60)
    logger.info("✅ Cleanup complete! Migration flag set.")


if __name__ == "__main__":
    main()
