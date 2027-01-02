import hashlib
import html
import json
import logging
import math
import os
import re
import time
from collections import defaultdict
from dataclasses import asdict
from datetime import datetime, timedelta, timezone
from decimal import Decimal
from itertools import chain
from types import SimpleNamespace
from typing import Dict, Any, Iterator, Optional, List, Tuple
from urllib.parse import urlsplit

import bson
import pymongo
from bson import Decimal128, ObjectId
from bson.errors import BSONError
from pymongo import MongoClient
from pymongo.errors import ConnectionFailure, OperationFailure, PyMongoError

from Application.helpers.utils import load_config
from Integration.mongo_tls import mongo_tls
from Application.helpers.geocoding import geocode_listing
from Application.helpers.listing_validator import (
    is_valid_listing,
    has_price_on_request,
    compute_content_fingerprint,
    compute_xsrc_fingerprint,
)
from Application.helpers.url_hash import url_hash
from Application.scraping.willhaben_private_coop import TRANSFER_DETAIL, TRANSFER_SLUG, transfer_ad_id
from Application.scraping.energy_certificate import PURCHASE_DETAIL, Certificate
from Application.helpers.vienna_addresses import match_address
from Application.scraping.purchase_identity import advert_id, property_groups
from Application.scraping.purchase_quality import (
    AUCTION_TITLE, AUCTION_URL, CLOCK_SKEW_SECONDS, EPOCH_SCALES, PORTALS, auction_ad, detail_link,
    PURCHASE_SOURCES, distinct_purchases, observation_seconds, purchase_tenure_fields, retry_detail_url, timestamp_seconds, verified_return,
)
from Application.helpers.mortgage import add_monthly_payment_calculation
from Application.telegram_delivery import preserve_delivery_state
from Application.coop_units import gesiba_url, has_street, same_unit, unit_key, unit_link
from Application.buyer_profiles import GLOBAL_VALIDATION, BUYER_PROFILES
from Application.profile_scoring import SCORES_VERSION, normalize_profile_inputs, profile_score_fields, score_profile, valid_score
from Domain.listing import ComparableContribution, ContributionEstimate, OriginalContribution
from Application.coop_contributions import provider_references
from Application.purchase_ranking import (
    advert_key, district_code, rank_purchases, with_verified_living_area, without_repeated_homes,
)

logger = logging.getLogger(__name__)

MAX_DETAIL_REFRESH = 60
COOP_GROUP_SIZE = 50

# Per-profile precalculation support
PROFILE_NAMES: list[str] = list(BUYER_PROFILES.keys())
_PROFILE_OUTPUTS = {'scores', 'scores_version', 'scores_updated_at'}
_PROFILE_INPUTS = {
    'bezirk', 'maklerprovision_pct', 'price_total', 'price_on_request', 'ubahn_walk_source',
} | {key for profile in BUYER_PROFILES.values() for key in profile['weights']}
# Project and guard the same fields. A certificate or price can change without
# advancing processed_at, and missing inputs can be filled during the backfill.
_PROFILE_SNAPSHOT = {
    'processed_at', 'is_genossenschaft', 'coop_kind', 'hwb_class_verified', 'hwb_checked_at',
} | _PROFILE_INPUTS | _PROFILE_OUTPUTS
LISTING_DELIVERY_CHANNELS = {"vienna", "coop", "private_coop"}
NON_EXPIRING_DELIVERY_CHANNELS = {"coop", "private_coop"}

# Large getMore responses timed out on the scheduled inventory reads. Limit the
# number of ads per response while still consuming the entire cursor.
_SNAPSHOT_BATCH_SIZE = 100


def _bson_sort_key(value) -> tuple:
    """Order scalar values as MongoDB does: null or missing, numbers, text, ids, booleans, dates."""
    if value is None:
        return (0,)
    if isinstance(value, bool):  # Before numbers: a bool is an int in Python.
        return 4, value
    if isinstance(value, Decimal128):
        value = value.to_decimal()
    if isinstance(value, (int, float, Decimal)):
        return (1, 0) if value != value else (1, 1, value)  # NaN is the lowest number.
    for rank, kind in ((2, str), (3, ObjectId), (5, datetime)):
        if isinstance(value, kind):
            return rank, value
    return (6,)  # Objects and arrays are never written to the sorted fields.


def partial_retry_limit() -> int:
    """Keep the per-source budget small even when draining a backlog."""
    try:
        limit = int(os.getenv('PARTIAL_RETRIES_PER_SOURCE') or '3')
    except ValueError:
        logger.warning("Invalid PARTIAL_RETRIES_PER_SOURCE, using 3")
        return 3
    return max(1, min(20, limit))


def _validate_listing_delivery_channel(channel: str) -> str:
    if not isinstance(channel, str) or channel not in LISTING_DELIVERY_CHANNELS:
        raise ValueError(f"unknown listing delivery channel: {channel}")
    return f"telegram_delivery.{channel}"


def _listing_delivery_query(
    url: str,
    fingerprint: str,
    prefix: str,
    *,
    non_expiring: bool = False,
) -> Dict[str, Any]:
    identity = [{"url": url}]
    if fingerprint:
        identity.append({"content_fingerprint": fingerprint})
    conditions = [
        {"$or": identity},
        {
            f"{prefix}.state": {
                "$nin": ["sent", "uncertain"]
                + (["claimed"] if non_expiring else [])
            }
        },
    ]
    if not non_expiring:
        conditions.append({"$or": [
            {f"{prefix}.claim_until": {"$exists": False}},
            {f"{prefix}.claim_until": None},
            {f"{prefix}.claim_until": {"$lte": time.time()}},
        ]})
    return {"$and": conditions}


def _valid_listing_delivery_identity(url: Any, fingerprint: Any) -> bool:
    return isinstance(url, str) and bool(url.strip()) and isinstance(fingerprint, str)


def _valid_listing_delivery_claim_token(claim_token: Any) -> bool:
    return isinstance(claim_token, str) and bool(claim_token.strip())


def _claimed_listing_delivery_query(
    url: str, fingerprint: str, prefix: str,
    claim_token: str,
) -> Dict[str, Any]:
    identity = [{"url": url}]
    if fingerprint:
        identity.append({"content_fingerprint": fingerprint})
    conditions = [
        {"$or": identity},
        {f"{prefix}.state": "claimed"},
        {f"{prefix}.claim_token": claim_token},
    ]
    return {"$and": conditions}


def is_valid_listing_data(listing: Dict, *, require_purchase_fields: bool = False) -> Tuple[bool, str]:
    """
    Validate listing data against GLOBAL_VALIDATION thresholds.
    Purchases need a floor area and an advertised price or explicit enquiry.
    Other callers may validate partial records or rentals.
    """
    config = GLOBAL_VALIDATION  # noqa: F811 - imported from buyer_profiles at module level
    price = listing.get('price_total')
    area = listing.get('area_m2')
    if require_purchase_fields:
        if listing.get('processed_at') is not None and observation_seconds(listing['processed_at']) is None:
            return False, "invalid processed_at"
        # An ad that says 'Preis auf Anfrage' is complete without a price.
        on_request = listing.get('price_on_request') is True
        if on_request and price is not None:
            return False, "conflicting purchase prices"
        if (price is None and not on_request) or area is None:
            return False, "missing price or area"
        for value in (area,) if on_request else (price, area):
            if (isinstance(value, bool) or not isinstance(value, (int, float))
                    or not math.isfinite(value) or value <= 0):
                return False, "invalid price or area"

    # Co-op RENTALS carry a MONTHLY RENT in price_total, not a purchase price, so the
    # GLOBAL_VALIDATION €/m² band (1000–20000, tuned for buying) must not apply — a
    # ~€12/m² monthly rent is normal and would otherwise be rejected as "invalid",
    # which silently emptied the /coop page (186 units seen, 0 upserted). Scoped to
    # coop_source == 'bautraeger_direct' (the mygewo rental feed), not
    # is_genossenschaft + absent buyable — Willhaben mistags ordinary purchase
    # listings as is_genossenschaft via keyword match and never sets buyable, so
    # that combination would silently bypass the purchase €/m² floor for them.
    # Private Willhaben transfers are also rentals, but are identified by the
    # stronger two-marker `coop_kind` classification rather than `coop_source`.
    # `buyable` stays as a second, defensive condition in case a buy-option unit
    # ever slips through either upstream filter.
    is_coop_rental = (
        (listing.get('coop_source') == 'bautraeger_direct'
         or listing.get('coop_kind') == 'private_transfer')
        and not listing.get('buyable', False)
    )

    if not is_coop_rental and price is not None and area is not None and area > 0:
        per_m2 = price / area
        if per_m2 < config['min_price_per_m2']:
            return False, f"price_per_m2 {per_m2:.0f} below minimum {config['min_price_per_m2']}"
        if per_m2 > config['max_price_per_m2']:
            return False, f"price_per_m2 {per_m2:.0f} above maximum {config['max_price_per_m2']}"

    return True, ""


def _validate_insert(row: Dict) -> Tuple[bool, str]:
    # Legacy co-op inserts require a rent but can omit floor area.
    if row.get('is_genossenschaft'):
        rent = row.get('price_total')
        if not isinstance(rent, (int, float)) or rent <= 0:
            return False, "invalid or missing rent"
    return is_valid_listing_data(row, require_purchase_fields=not row.get('is_genossenschaft'))


def normalize_source(row: Dict) -> None:
    """Listing objects can carry Enums, which BSON cannot encode."""
    for field in ('source', 'source_enum'):
        value = row.get(field)
        if hasattr(value, 'value'):
            row[field] = value.value
    if not row.get('source_enum'):
        row['source_enum'] = row.get('source')


def is_purchase(row: Dict) -> bool:
    return not row.get('is_genossenschaft') and row.get('coop_kind') != 'private_transfer'


def attach_purchase_scores(row: Dict, mongo) -> bool:
    """Publish the complete score set with its observation or queue the URL for retry."""
    if not is_purchase(row):
        return True
    try:
        row.update(profile_score_fields(row))
        return True
    except ValueError as exc:
        logger.error("Deferring purchase for scoring retry (%s)", exc)
        mongo.save_partial_purchase(row, 'incomplete buyer scores')
        return False


def start_history(row: Dict) -> None:
    """Capture our observation independently of the publisher's posting date."""
    observed = observation_seconds(row.get('processed_at')) or time.time()
    row['first_scraped_at'] = min(observation_seconds(row.get('first_scraped_at')) or observed, observed)
    row['price_at_scrape'] = row.get('price_at_scrape') or row.get('price_total')


def history_fields(existing: Dict, incoming: Dict) -> Dict:
    """First observation and opening ask are immutable, even across a full replace."""
    history = existing.get('price_history') or []
    first = existing.get('first_scraped_at')
    prior = existing.get('processed_at')
    opening = history[0].get('price_total') if history else None
    initially_unpriced = (history[0] if history else existing).get('price_on_request') is True
    return {
        'first_scraped_at': first or prior or incoming.get('first_scraped_at') or time.time(),
        'first_seen_estimated': existing.get('first_seen_estimated', not first),
        'price_at_scrape': existing.get('price_at_scrape') or (None if initially_unpriced else
                           opening or existing.get('price_total') or incoming.get('price_total')),
    }


def refreshed_listing(existing: Dict, incoming: Dict, *, reactivate=False) -> Dict:
    replacement = preserve_delivery_state(existing, incoming)
    # A fresh search hit can change the advertised price without proving a return.
    # Preserve the last price and advertiser of the closed interval separately.
    if existing.get('listing_status') == 'taken' and not reactivate:
        replacement['price_at_removal'] = existing.get('price_at_removal') or existing.get('price_total')
        replacement['agency_name'] = existing.get('agency_name')
    replacement.update(history_fields(existing, incoming))
    for field in ('listing_status', 'taken_at', 'offline_reason', 'availability_checked_at',
                  'availability_result', 'purchase_reserved', 'price_history', 'times_relisted', 'relist_events',
                  'transfer_status', 'transfer_checked_at', 'property_id', 'price_checked_at'):
        if field in existing:
            replacement[field] = existing[field]
    # Costs read beside one rent say nothing about the next. A transfer re-scrape brings its own Ablöse.
    if (not reactivate and existing.get('coop_kind') != 'private_transfer'
            and existing.get('price_total') == incoming.get('price_total')):
        for field in ('deposit_eur', 'deposit_months', 'abloese_eur', 'provider_checked_at'):
            if field in existing:
                replacement[field] = existing[field]
    if not replacement.get('agency_name') and existing.get('agency_name'):
        replacement['agency_name'] = existing['agency_name']
    changes = handle_fingerprint_match(existing, incoming, reactivate=reactivate)
    replacement.update(changes)
    if reactivate:
        replacement.update(purchase_reserved=False, listing_status='active', url_is_valid=True,
                           taken_at=None, offline_reason=None, availability_checked_at=None, availability_result=None)
    return replacement


def find_coop_unit(collection, group: str, listing: Dict) -> Optional[Dict]:
    """Find the saved row of this flat among those that share its xsrc fingerprint."""
    query = {"content_fingerprint_xsrc": group}
    first = collection.find_one(query)
    if not first or same_unit(first, listing):
        return first
    return next((row for row in collection.find(query) if same_unit(row, listing)), None)


def observation_filter(row: Dict) -> Dict:
    """Reject writes racing a withdrawal, photo repair or newer observation."""
    return {key: row.get(key) for key in ('_id', 'processed_at', 'image_url', 'url_is_valid', 'listing_status', 'taken_at',
                                          'transfer_checked_at', 'availability_checked_at', 'first_scraped_at',
                                          'property_id', 'price_checked_at')}


def unchanged_filter(row: Dict) -> Dict:
    """Match only the exact document that was read. A replacement drops whatever it does not
    carry over, so a send, a withdrawal or any later field written meanwhile must stop it."""
    return {'_id': row['_id'], '$expr': {'$eq': ['$$ROOT', {'$literal': row}]}}


def availability_fields(state: str, checked_at: datetime) -> Dict:
    """Use the time the portal answered for both the check and any withdrawal."""
    fields = {'availability_checked_at': checked_at, 'availability_result': state}
    if state in ('sold', 'removed'):
        fields.update(listing_status='taken', taken_at=checked_at, offline_reason=state, url_is_valid=False)
    if state in ('active', 'reserved'):
        fields['purchase_reserved'] = state == 'reserved'
    return fields


def handle_fingerprint_match(existing: Dict, incoming: Dict, *, reactivate=False) -> Dict:
    """
    Build the $set payload for an existing_by_fingerprint match (main.py's
    save loop). Replaces a bare `continue` (silent skip) with an actual update:
    always track price changes; additionally log a relist cycle when the
    matched doc was 'taken'. Returns a dict of fields to $set — does not
    write to Mongo itself (caller does the update_one).
    """
    observed = observation_seconds(incoming.get('processed_at'))
    recorded_at = datetime.fromtimestamp(observed, timezone.utc) if observed else datetime.now(timezone.utc)
    update: Dict[str, Any] = {}

    # A publisher can keep advertising a deleted image. Keep the verified
    # replacement until the same ad supplies a different photo or is reposted.
    broken = existing.get('replaced_image_url')
    same_ad = existing.get('url') == incoming.get('url')
    if broken and existing.get('image_url') and (same_ad or reactivate):
        image = incoming.get('image_url')
        if same_ad and (not image or image in (broken, existing['image_url'])):
            update.update(image_url=existing['image_url'], replaced_image_url=broken)
        else:
            update.update(image_url=image, replaced_image_url=None)

    old_price = existing.get('price_total')
    new_price = incoming.get('price_total')
    on_request = new_price is None and incoming.get('price_on_request') is True
    if (new_price is not None or on_request) and (new_price != old_price or on_request != bool(existing.get('price_on_request'))):
        if old_price is not None or existing.get('price_on_request') is True:
            price_history = list(existing.get('price_history') or [])
            previous = {'price_total': old_price, 'recorded_at': recorded_at}
            if old_price is None:
                previous['price_on_request'] = True
            price_history.append(previous)
            update['price_history'] = price_history
        update.update(price_total=new_price, price_on_request=on_request)
        # Scrapers compute these from the new asking price before the save.
        for field in ('price_per_m2', 'estimated_equity_eur', 'estimated_down_pct', 'estimated_down_pct_kimv'):
            update[field] = None if on_request else incoming.get(field)

    if reactivate and existing.get('listing_status') == 'taken':
        taken_at = existing.get('taken_at')
        withdrawn = timestamp_seconds(taken_at)
        days_off_market = max(0, int((recorded_at.timestamp() - withdrawn) // 86400)) if withdrawn else 0
        relist_events = list(existing.get('relist_events', []))
        relist_events.append({
            'delisted_at': taken_at,
            'reason': existing.get('offline_reason'),
            'price_at_removal': existing.get('price_at_removal') or old_price,
            'prior_url': existing.get('url'),
            'agency_name': existing.get('agency_name'),
            'republished_at': recorded_at,
            'days_off_market': days_off_market,
            'price_at_relist': new_price if new_price is not None or on_request else old_price,
        })
        update['relist_events'] = relist_events
        update['times_relisted'] = existing.get('times_relisted', 0) + 1
        update['listing_status'] = 'active'
        update['taken_at'] = None
        update['price_at_removal'] = None
        update['offline_reason'] = None
        update['url_is_valid'] = True
        update['purchase_reserved'] = False
        update['availability_checked_at'] = None
        update['availability_result'] = None

    return update


def _completeness_score(doc: Dict) -> int:
    """Count of non-null fields, excluding Mongo/bookkeeping keys that are
    always present and don't reflect scrape data quality."""
    _EXCLUDE = {"_id", "content_fingerprint", "unit_fingerprint", "source_enum",
                "url", "processed_at", "sent_to_telegram", "sent_to_telegram_at"}
    return sum(1 for k, v in doc.items() if k not in _EXCLUDE and v not in (None, "", []))


def pick_canonical_doc(docs: List[Dict]) -> Dict:
    """Given multiple docs sharing a unit_fingerprint, pick the display
    canonical one: most non-null fields wins; tie-break on earliest
    first_scraped_at. Per spec 'Resolved decisions' table."""
    return sorted(
        docs,
        key=lambda d: (-_completeness_score(d), d.get("first_scraped_at") or float("inf")),
    )[0]


class KeyMailQueue:
    """Keep delivery claims on the seat so key rotation cancels queued mail."""

    def __init__(self, seats):
        self.seats = seats

    def claim(self, now, lease):
        return self.seats.find_one_and_update(
            {"state": "active", "paid_until": {"$gt": now},
             "key_mail.status": "queued", "key_mail.due": {"$lte": now}},
            {"$set": {"key_mail.lease": lease, "key_mail.due": now + timedelta(minutes=5)},
             "$inc": {"key_mail.attempts": 1}},
            projection={"reservation": 1, "key_hash": 1, "key_mail": 1},
            sort=[("key_mail.due", 1)], return_document=pymongo.ReturnDocument.AFTER,
        )

    def active(self, claim, digest):
        return self.seats.find_one({**claim, "key_hash": digest, "state": "active",
                                    "paid_until": {"$gt": datetime.now(timezone.utc)}}, {"_id": 1})

    def retry(self, claim, due):
        self.seats.update_one(claim, {"$set": {"key_mail.due": due}, "$unset": {"key_mail.lease": ""}})

    def sent(self, claim, now):
        self.seats.update_one(claim, {"$set": {"key_mail": {"status": "sent", "sent_at": now}}})


class WatchQueue:
    """Compare the homes people watch with their ads as we last read them."""

    def __init__(self, db):
        self.accounts = db["web_accounts"]
        self.listings = db["listings"]

    def changes(self):
        """Yield (account, watch, listing, event). The event is 'gone', 'drop' or 'rebase'."""
        accounts = list(self.accounts.find({"watching.0": {"$exists": True}}, {"email": 1, "watching": 1}))
        ids = {ObjectId(watch["id"]) for account in accounts for watch in account["watching"]}
        fields = ("url processed_at purchase_reserved title bezirk listing_status offline_reason url_is_valid is_genossenschaft coop_kind coop_source buyable "
                  "price_total price_is_estimated price_history area_m2")
        rows = {str(row["_id"]): row for row in self.listings.find(
            {"_id": {"$in": list(ids)}}, dict.fromkeys(fields.split(), 1))} if ids else {}
        for account in accounts:
            for watch in account["watching"]:
                row = rows.get(watch["id"])
                event = row and self._event(watch.get("price"), row)
                if event:
                    yield account, watch, row, event

    @staticmethod
    def _event(seen, row):
        if row.get("listing_status") == "taken":
            return "gone"
        price = row.get("price_total")
        if (row.get("is_genossenschaft") or row.get("coop_kind") == "private_transfer" or row.get("url_is_valid") is False
                or row.get("price_is_estimated") or price is None or price == seen or not is_valid_listing_data(row)[0]):
            return None
        # A real change keeps the old ask in the history. Correcting a misread price does not.
        changed = any(old and old.get("price_total") == seen for old in row.get("price_history") or [])
        if seen is None or price >= seen or not changed:
            return "rebase"
        # As in price-cuts.ts: larger falls are usually corrected ads, and 1.2 is one price with and without 20% VAT.
        return "rebase" if price < seen * .7 or abs(seen / price - 1.2) < .003 else "drop"

    @staticmethod
    def _watch(account, watch, **match):
        return {"_id": account["_id"], "watching": {"$elemMatch": {"id": watch["id"], "price": watch.get("price"), **match}}}

    def claim(self, account, watch, now):
        """Stopping a watch or deleting the account cancels the mail. An interrupted run retries after the lease."""
        return self.accounts.update_one(
            self._watch(account, watch, **{"$or": [{"due": None}, {"due": {"$lte": now}}]}),
            {"$set": {"watching.$.due": now + timedelta(minutes=5)}, "$inc": {"watching.$.attempts": 1}},
        ).modified_count == 1

    def retry(self, account, watch, due):
        self.accounts.update_one(self._watch(account, watch), {"$set": {"watching.$.due": due}})

    def settle(self, account, watch, row, event):
        self.accounts.update_one(self._watch(account, watch), {"$pull": {"watching": {"id": watch["id"]}}} if event == "gone" else {
            "$set": {"watching.$.price": row["price_total"]}, "$unset": {"watching.$.due": "", "watching.$.attempts": ""}})


def migration_manifest(db):
    """Fingerprint every document without decoding BSON or relying on insertion order."""
    result = {}
    for info in db.list_collections():
        name = info["name"]
        if info["type"] != "collection" or name.startswith("system."):
            raise ValueError(f"Unsupported namespace for migration: {name}")
        collection = db[name]
        digest = hashlib.sha256()
        for batch in collection.find_raw_batches(sort=[("_id", 1)]):
            digest.update(batch)
        result[name] = {
            "options": info["options"],
            "indexes": collection.index_information(),
            "count": collection.count_documents({}),
            "sha256": digest.hexdigest(),
        }
    return result


class MongoDBHandler:
    def __init__(self, uri: str = None, db_name: str = "immo", collection_name: str = "listings",
                 *, maintain_indexes: bool = True):
        config = load_config()
        self.uri = uri or config.get("mongodb_uri") or os.environ.get("MONGODB_URI", "mongodb://localhost:27017/")

        try:
            with mongo_tls() as tls:
                self.client = MongoClient(self.uri, serverSelectionTimeoutMS=30000,
                                          connectTimeoutMS=30000, socketTimeoutMS=30000, **tls)
            self.db = self.client[db_name]
            self.collection = self.db[collection_name]
            self.metrics_collection = self.db["validation_metrics"]
            self.outreach_collection = self.db["outreach_jobs"]
            self.source_meta_collection = self.db["source_meta"]

            # Test the connection
            self.client.admin.command('ping')
            logging.info("✅ MongoDB connection successful!")
            
        except Exception as e:
            logging.error(f"❌ MongoDB connection failed: {e}")
            self.client = None
            self.db = None
            self.collection = None
        
        if not maintain_indexes:
            return

        # Try to create index, but don't fail if authentication is required
        try:
            self.collection.create_index("url", unique=True)
            self.collection.create_index([("content_fingerprint", 1), ("source_enum", 1)])
            self.collection.create_index([("source_enum", 1), ("score", -1)])
            self.collection.create_index([("bezirk", 1), ("price_per_m2", 1)])
            self.collection.create_index([("url_is_valid", 1), ("processed_at", -1)])
            self.collection.create_index([("sent_to_telegram", 1), ("processed_at", -1)])
            self.collection.create_index("price_total")
            self.collection.create_index("processed_at")
            self.collection.create_index([("score", -1), ("processed_at", -1)], name='score_processed_idx')
            self.collection.create_index("year_built")
            self.collection.create_index([("listing_status", 1), ("processed_at", -1)])
            self.collection.create_index([("listing_status", 1), ("source_enum", 1)])
            self.collection.create_index([("listing_status", 1), ("bezirk", 1)])
            # Co-op cross-source dedup key (v1): only set on genossenschaft listings.
            self.collection.create_index(
                "content_fingerprint_xsrc",
                partialFilterExpression={"content_fingerprint_xsrc": {"$exists": True}},
                name="coop_xsrc_fp",
            )
            # Per-profile score indexes (compound with processed_at for stable tiebreak)
            for _profile in PROFILE_NAMES:
                try:
                    self.collection.create_index(
                        [(f"scores.{_profile}", -1), ("processed_at", -1)],
                        name=f"scores_{_profile}_idx",
                    )
                except Exception as e:
                    logging.warning(f"Could not create index scores.{_profile}: {e}")
        except pymongo.errors.OperationFailure as e:
            if "authentication" in str(e).lower() or "unauthorized" in str(e).lower():
                print(f"⚠️  MongoDB authentication required, skipping index creation: {e}")
            else:
                print(f"⚠️  Could not create MongoDB index: {e}")
        except Exception as e:
            print(f"⚠️  MongoDB initialization warning: {e}")

        # Create outreach job queue indexes
        try:
            self.outreach_collection.create_index([('status', 1), ('next_retry', 1)])
            self.outreach_collection.create_index([('recipient_email', 1)])
        except Exception as e:
            logging.warning(f"Could not create outreach indexes: {e}")

    def check_worker_permissions(self):
        """Check effective grants without writing probes into production collections."""
        auth = self.db.command('connectionStatus', showPrivileges=True)['authInfo']
        write = {'find', 'insert', 'update'}
        indexed = write | {'createIndex'}
        required = {
            'listings': indexed, 'alert_deliveries': indexed, 'coop_channel_sends': indexed | {'remove'},
            'source_meta': write, 'partial_purchases': indexed, 'validation_metrics': write,
            'listing_photos': write, 'scan_runs': {'insert'}, 'alert_subscriptions': {'find'},
            'umland_homes': write, 'vienna_houses': write,
            **{name: {'find', 'update'} for name in ('upgrade_requests', 'mcp_seats', 'web_accounts')},
        }
        for collection, actions in required.items():
            missing = actions.copy()
            for grant in auth['authenticatedUserPrivileges']:
                scope = grant['resource']
                if scope.get('anyResource') or (scope.get('db') in ('', self.db.name)
                                                and scope.get('collection') in ('', collection)):
                    missing.difference_update(grant['actions'])
            if missing:
                raise PermissionError(f"Missing MongoDB permissions for {collection}: {sorted(missing)}")

    def close(self):
        """Close the MongoDB connection"""
        if hasattr(self, 'client') and self.client:
            self.client.close()

    def __del__(self):
        """Destructor to ensure connection is closed"""
        self.close()

    def _prepare_insert(self, row: Dict) -> bool:
        if not is_purchase(row):
            return True
        row['processed_at'] = observation_seconds(row.get('processed_at')) or time.time()
        normalize_profile_inputs(row)
        return attach_purchase_scores(row, self)

    def insert_listing(self, listing: Dict) -> bool:
        listing_data = dict(listing)
        listing_data.pop('validated_url', None)
        start_history(listing_data)
        if not listing_data.get('is_genossenschaft') and auction_ad(listing_data.get('url'), listing_data.get('title')):
            return False
        # Scrapers may try an early insert before the integrated save records failures.
        valid, reason = _validate_insert(listing_data)
        if not valid:
            logging.info(f"🚫 Skipping save: validation failed — {reason}")
            source = listing_data.get('source_enum', listing_data.get('source', 'unknown'))
            self.increment_validation_failure(source)
            return False

        normalize_source(listing_data)
        geocode_listing(listing_data)
        fingerprint = compute_content_fingerprint(listing_data)
        listing_data['content_fingerprint'] = fingerprint

        # Co-op cross-source dedup (v1): collapse same unit across Willhaben + Bauträger.
        # compute_xsrc_fingerprint() expects attribute-style access (it was written against
        # the Listing dataclass), but insert_listing() always receives a plain dict — wrap
        # it in SimpleNamespace so the same fields resolve without touching that function.
        if listing_data.get('is_genossenschaft'):
            xfp = compute_xsrc_fingerprint(SimpleNamespace(**listing_data))
            if xfp:
                listing_data['content_fingerprint_xsrc'] = xfp
                try:
                    existing = find_coop_unit(self.collection, xfp, listing_data)
                    if existing:
                        # Prefer Bauträger-direct (canonical apply URL) over Willhaben.
                        if (listing_data.get('coop_source') == 'bautraeger_direct'
                                and existing.get('coop_source') == 'willhaben'):
                            return self._replace_preserving_state(existing, listing_data)
                        logging.info(f"🚫 Skipping cross-source co-op duplicate: {xfp}")
                        return True
                except pymongo.errors.DuplicateKeyError:
                    return False
                except pymongo.errors.OperationFailure as e:
                    if "authentication" in str(e).lower() or "unauthorized" in str(e).lower():
                        print(f"MongoDB co-op dedup error: command insert requires authentication, full error: {e}")
                    else:
                        print(f"MongoDB co-op dedup error: {e}")
                    return False
                except Exception as e:
                    print(f"MongoDB co-op dedup error: {e}")
                    return False

        try:
            identity = {"content_fingerprint": fingerprint,
                        "source_enum": listing_data.get('source_enum', listing_data.get('source'))}
            if not listing_data.get('is_genossenschaft'):
                identity["agency_name"] = listing_data.get('agency_name')
            existing_fingerprint = self.collection.find_one(identity)
            if existing_fingerprint:
                logging.info(f"🚫 Skipping duplicate by content fingerprint: {listing_data.get('title')} (URL: {listing_data.get('url')})")
                return True
            if not self._prepare_insert(listing_data):
                return False
            self.collection.insert_one(listing_data)
            return True
        except pymongo.errors.DuplicateKeyError:
            return False
        except pymongo.errors.OperationFailure as e:
            if "authentication" in str(e).lower() or "unauthorized" in str(e).lower():
                print(f"MongoDB insert error: command insert requires authentication, full error: {e}")
            else:
                print(f"MongoDB insert error: {e}")
            return False
        except Exception as e:
            print(f"MongoDB insert error: {e}")
            return False

    @staticmethod
    def _coop_replacement(existing: Dict, listing: Dict, *, alias=None) -> Dict:
        """Build the replacement for an existing co-op doc with fresh data, carrying over the state
        the scrape can't know: delivery state and the detail-page-resolved
        builder/image fields. Fresh resolved values win, while an existing empty
        string remains the terminal sentinel for a resolved-but-empty result."""
        checked = observation_seconds(listing.get('processed_at'))
        withdrawn = timestamp_seconds(existing.get('taken_at'))
        # A newly advertised developer unit is a new cycle. Private transfers
        # have a separate status verifier and can remain reserved for weeks.
        returned = (listing.get('coop_source') == 'bautraeger_direct' and existing.get('listing_status') == 'taken'
                    and checked is not None and withdrawn is not None and checked > withdrawn)
        replacement = refreshed_listing(existing, listing, reactivate=returned)
        location = existing if has_street(existing.get('address')) else alias
        if ((listing.get('content_fingerprint_xsrc') or '').startswith('gesiba:')
                and location and has_street(location.get('address')) and not has_street(listing.get('address'))):
            # A postcode-only refresh can still contain a newer rent. Keep the
            # known street and its location together when replacing the row.
            for field in ('address', 'coordinates', 'coordinate_source'):
                if field in location:
                    replacement[field] = location[field]
        return {'_id': existing['_id'], **replacement}  # MongoDB stores the id first, unchanged_filter compares the order.

    def _replace_preserving_state(self, existing: Dict, listing: Dict, *, alias=None) -> bool:
        replacement = self._coop_replacement(existing, listing, alias=alias)
        matched = self.collection.replace_one(unchanged_filter(existing), replacement).matched_count
        if not matched:
            logger.info("Skipped co-op replacement after a concurrent update")
        return bool(matched)

    def refresh_coop_listings(self, listings: List[Dict], stored: Dict[str, Dict]) -> set[str]:
        """Refresh a group of known units, given their whole stored documents by URL.

        Return the URLs that are certainly saved. The caller saves the others with
        upsert_coop_listing, which rereads each row, so repeating a unit is harmless."""
        try:
            return self._refresh_coop_group(listings, stored)
        except Exception as e:
            logger.warning("Saving %d co-op units one by one, the group write failed (%s)",
                           len(listings), type(e).__name__)
            return set()

    def _refresh_coop_group(self, listings: List[Dict], stored: Dict[str, Dict]) -> set[str]:
        rows, photos = {}, {}
        for listing in listings:
            row = dict(listing)
            url = row['url']
            row.pop('validated_url', None)
            gallery = row.pop('image_urls', None)
            try:
                start_history(row)
                if not is_valid_listing_data(row)[0]:
                    continue
                geocode_listing(row)
                if row.get('is_genossenschaft') and (key := compute_xsrc_fingerprint(SimpleNamespace(**row))):
                    row['content_fingerprint_xsrc'] = key
                row['content_fingerprint'] = compute_content_fingerprint(row)
                row = self._coop_replacement(stored[url], row)
                bson.encode(row)
            except Exception:
                continue  # Only this unit goes one by one, where the error is logged.
            rows[url], photos[url] = row, gallery

        # A flat that is also listed under another URL, or that predates its provider
        # key, needs the lookups of the one-by-one path.
        members = defaultdict(list)
        keys = [row['content_fingerprint_xsrc'] for row in rows.values() if row.get('content_fingerprint_xsrc')]
        for row in chain(rows.values(), self.collection.find(
                {'content_fingerprint_xsrc': {'$in': keys}},
                {key: 1 for key in ('url', 'builder_url', 'coop_source', 'content_fingerprint_xsrc')})):
            members[row.get('content_fingerprint_xsrc')].append(row)
        for url, row in list(rows.items()):
            key = row.get('content_fingerprint_xsrc')
            if key and (any(other['url'] != url and same_unit(other, row) for other in members[key])
                        or key.startswith('gesiba:') and stored[url].get('content_fingerprint_xsrc') != key):
                del rows[url]
        if not rows:
            return set()
        self.save_photos({url: photos[url] for url in rows})
        try:
            writes = [pymongo.ReplaceOne(unchanged_filter(stored[url]), row) for url, row in rows.items()]
            if self.collection.bulk_write(writes, ordered=False).matched_count == len(writes):
                return set(rows)
        except pymongo.errors.BulkWriteError:
            pass
        # Some units were refused or changed since they were read. Only an exact copy proves a save.
        saved = {row['url'] for row in self.collection.find(
            {'$or': [unchanged_filter(row) for row in rows.values()]}, {'url': 1})}
        logger.warning("Saving %d of %d co-op units one by one, refused or changed since they were read",
                       len(rows) - len(saved), len(rows))
        return saved

    def upsert_coop_listing(self, listing: Dict) -> str:
        """Upsert a co-op listing WITHOUT the price>0 gate (co-op units often
        have no purchase price). Mirrors the co-op branch of
        save_listings_to_mongodb (validation → xsrc dedup → url upsert →
        fingerprint dedup → insert) minus scoring.

        Preserves send-state on update so a minutely re-poll never resets
        sent_to_telegram and re-spams. Returns one of:
        "inserted" | "updated" | "duplicate" | "invalid" | "error"."""
        listing_data = dict(listing)
        listing_data.pop('validated_url', None)
        photos = listing_data.pop('image_urls', None)
        start_history(listing_data)
        if self.collection is None:
            return "error"
        valid, reason = is_valid_listing_data(listing_data)
        if not valid:
            logging.info(f"🚫 coop upsert skipped — {reason}")
            return "invalid"
        self.save_photos({listing_data.get('url'): photos})
        try:
            geocode_listing(listing_data)
            # Cross-source dedup (Willhaben ↔ Bauträger-direct for one unit).
            if listing_data.get('is_genossenschaft'):
                xfp = compute_xsrc_fingerprint(SimpleNamespace(**listing_data))
                if xfp:
                    listing_data['content_fingerprint_xsrc'] = xfp
                    existing = find_coop_unit(self.collection, xfp, listing_data)
                    if not existing and xfp.startswith("gesiba:"):
                        # The first refresh of a legacy unit must also recognize
                        # its old, address-based fingerprint under either URL.
                        link = gesiba_url(xfp.removeprefix("gesiba:"))
                        legacy = self.collection.find({
                            "is_genossenschaft": True, "coop_kind": {"$ne": "private_transfer"},
                            "$or": [{"builder_url": link}, {"url": link}],
                        })
                        existing = max(legacy, key=lambda row: has_street(row.get("address")), default=None)
                    if existing and existing.get('url') != listing_data.get('url'):
                        if xfp.startswith("gesiba:"):
                            # The poll already chose the best current URL. Refresh
                            # it even when only the postcode-only alias remains.
                            target = self.collection.find_one({"url": listing_data.get("url")}) or existing
                            listing_data['content_fingerprint'] = xfp
                            updated = self._replace_preserving_state(target, listing_data, alias=existing)
                            return "updated" if updated else "duplicate"
                        if (listing_data.get('coop_source') == 'bautraeger_direct'
                                and existing.get('coop_source') == 'willhaben'):
                            # Migrate the Willhaben row to the Bauträger-direct
                            # one: replace wholesale (not a 4-field $set) so rent,
                            # area, features, coordinates etc. don't go stale.
                            listing_data['content_fingerprint'] = compute_content_fingerprint(listing_data)
                            if not self._replace_preserving_state(existing, listing_data):
                                return "duplicate"
                            logging.info(f"🔁 coop xsrc migrated to bautraeger_direct: {xfp}")
                            return "updated"
                        logging.info(f"🚫 coop xsrc duplicate: {xfp}")
                        return "duplicate"

            listing_data['content_fingerprint'] = compute_content_fingerprint(listing_data)

            existing_by_url = self.collection.find_one({"url": listing_data.get('url')})
            if existing_by_url:
                return "updated" if self._replace_preserving_state(existing_by_url, listing_data) else "duplicate"

            source_enum = listing_data.get('source_enum', listing_data.get('source', ''))
            existing_by_fp = self.collection.find_one(
                {"content_fingerprint": listing_data['content_fingerprint'],
                 "source_enum": source_enum})
            if existing_by_fp:
                logging.info(f"🚫 coop fingerprint duplicate: {listing_data.get('url')}")
                return "duplicate"

            self.collection.insert_one(listing_data)
            return "inserted"
        except Exception as e:
            logging.error(f"upsert_coop_listing error: {e}")
            return "error"

    def profile_score_rows(self, batch: int):
        """Include historical purchases without touching co-ops or private transfers."""
        purchases = {'is_genossenschaft': {'$ne': True}, 'coop_kind': {'$ne': 'private_transfer'}}
        projection = {key: 1 for key in _PROFILE_SNAPSHOT}
        return self.collection.find(purchases, projection).sort('_id', 1).batch_size(batch)

    def backfill_profile_scores(self, updates) -> int:
        """A concurrent refresh wins. Never replace listing facts or the raw scraper score."""
        operations = []
        for row, fields in updates:
            match = {key: {'$eq': row.get(key)} for key in _PROFILE_SNAPSHOT}
            match['_id'] = row['_id']
            operations.append(pymongo.UpdateOne(match, {'$set': fields}))
        return self.collection.bulk_write(operations, ordered=False).modified_count

    def upsert_listing_with_history(self, listing: Dict) -> bool:
        """Insert or update listing with price history tracking.

        On new listing: set first_scraped_at = processed_at, price_at_scrape = price_total
        On existing listing with price change: push old price to price_history
        Returns True on success, False on validation failure.
        """
        listing = dict(listing)
        validated_url = listing.pop('validated_url', None)
        valid, reason = _validate_insert(listing)
        if not valid:
            logging.info(f"🚫 Skipping: validation failed — {reason}")
            return False

        normalize_source(listing)
        geocode_listing(listing)
        fingerprint = compute_content_fingerprint(listing)
        listing['content_fingerprint'] = fingerprint

        from Application.helpers.listing_validator import compute_unit_fingerprint as _compute_unit_fp
        from Domain.listing import Listing as _Listing
        try:
            _tmp = _Listing(url=listing.get('url', ''), source=listing.get('source_enum', listing.get('source')))
            for _f in ("area_m2", "rooms", "bezirk", "address", "coordinates", "coordinate_source"):
                if _f in listing:
                    setattr(_tmp, _f, listing[_f])
            listing['unit_fingerprint'] = _compute_unit_fp(_tmp)
        except Exception as e:
            logging.warning(f"unit_fingerprint computation failed: {e}")
            listing['unit_fingerprint'] = None

        try:
            existing = self.collection.find_one({
                "content_fingerprint": fingerprint,
                "source_enum": listing.get('source_enum', listing.get('source')),
                "agency_name": listing.get('agency_name'),
            })

            if not existing:
                start_history(listing)
                listing['price_history'] = []
                listing['listing_status'] = 'active'
                try:
                    # Keep the original evidence for verified_return on a duplicate URL.
                    new = dict(listing)
                    if not self._prepare_insert(new):
                        return False
                    self.collection.insert_one(new)
                    return True
                except pymongo.errors.DuplicateKeyError:
                    existing = self.collection.find_one({"url": listing.get('url')})
                    if not existing:
                        return False
            withdrawn = existing.get('listing_status') == 'taken'
            if withdrawn and (existing.get('coop_kind') == 'private_transfer' or not verified_return(
                    existing, url=listing.get('url'), validated_url=validated_url, processed_at=listing.get('processed_at'))):
                return False
            observed = observation_seconds(listing.get('processed_at')) or time.time()
            update = {
                **history_fields(existing, listing),
                **handle_fingerprint_match(existing, listing, reactivate=withdrawn),
                'price_total': listing.get('price_total'), 'processed_at': observed,
                'unit_fingerprint': listing.get('unit_fingerprint'),
            }
            if withdrawn:
                update['url'] = listing['url']
            match = observation_filter(existing)
            if is_purchase(existing) and is_purchase(listing):
                # History updates may be sparse. Score the resulting observation,
                # guarding against a concurrent price or certificate repair.
                facts = {key: value for key, value in listing.items() if value is not None or withdrawn}
                if listing.get('ubahn_walk_source') != 'listing':
                    facts.pop('ubahn_walk_minutes', None)
                if 'maklerprovision_pct' in facts:
                    facts.setdefault('is_provisionsfrei', None)
                current = normalize_profile_inputs({**existing, **facts, **update, 'price_per_m2': None,
                                                    'bezirk_score': None})
                if not attach_purchase_scores(current, self):
                    return False
                update.update({key: current[key] for key in _PROFILE_INPUTS | _PROFILE_OUTPUTS if key in current})
                match.update({key: {'$eq': existing.get(key)} for key in _PROFILE_SNAPSHOT})
            return bool(self.collection.update_one(match, {"$set": update}).matched_count)
        except Exception as e:
            logging.error(f"❌ upsert_listing_with_history error: {e}")
            return False

    def correct_purchase_price(self, row: Dict, fields: Dict) -> bool:
        """Correct only the snapshot rechecked against the publisher, without renewing it."""
        query = observation_filter(row)
        query.update({key: row.get(key) for key in ('url', 'parent_project_id', 'price_total',
                                                  'price_at_scrape', 'price_history', 'price_on_request',
                                                  'bezirk', 'area_m2', 'rooms', 'unit_number', 'price_per_m2',
                                                  'betriebskosten', 'betriebskosten_estimated', 'betriebskosten_breakdown',
                                                  'estimated_equity_eur',
                                                  'estimated_down_pct', 'estimated_down_pct_kimv')})
        if 'scores' in fields:
            query.update({key: {'$eq': row.get(key)} for key in _PROFILE_SNAPSHOT | {
                'energy_class', 'condition', 'window_type', 'title'}})
        return bool(self.collection.update_one(query, {'$set': fields}).matched_count)

    def sale_snapshots(self, source=None):
        """Only active ads need price checks. Include withdrawn ads when linking history."""
        query = {'is_genossenschaft': {'$ne': True}, 'coop_kind': {'$ne': 'private_transfer'},
                 'coop_source': {'$ne': 'bautraeger_direct'},
                 'source_enum': {'$in': [*PURCHASE_DETAIL, *PORTALS]},
                 '$nor': [{'url': AUCTION_URL}, {'title': AUCTION_TITLE}, {'url': {'$regex': '/mietwohnungen/'}}]}
        if source:
            query.update(source_enum=source, listing_status={'$ne': 'taken'}, url_is_valid={'$ne': False})
        fields = ('source_enum url title address floor unit_number rooms bezirk area_m2 price_total price_on_request '
                  'parent_project_id processed_at price_checked_at property_id listing_status url_is_valid taken_at purchase_reserved')
        if source:
            fields += (' builder_url availability_checked_at image_url price_per_m2 estimated_equity_eur estimated_down_pct estimated_down_pct_kimv'
                       ' energy_class year_built facade_renovated roof_renovated window_type hwb_value condition'
                       ' betriebskosten_estimated betriebskosten betriebskosten_breakdown')
        else:
            fields += ' relist_events.delisted_at'

        def read():
            return list(self.collection.find(query, {k: 1 for k in fields.split()}, batch_size=_SNAPSHOT_BATCH_SIZE))

        try:
            return read()
        except (pymongo.errors.AutoReconnect, pymongo.errors.CursorNotFound):
            # getMore cannot be retried on a lost cursor. Discard the partial read before any writes.
            logger.warning("Retrying sale snapshot for %s", source or "all publishers")
            return read()

    def save_photos(self, galleries: Dict[str, Optional[List[str]]]) -> None:
        """Keep whole galleries out of the documents every search scans. A failure never costs a listing save."""
        writes = [pymongo.UpdateOne({'_id': url}, {'$set': {'photos': photos}}, upsert=True)
                  for url, photos in galleries.items() if photos]
        try:
            for start in range(0, len(writes), 250):
                self.db['listing_photos'].bulk_write(writes[start:start + 250], ordered=False)
        except PyMongoError as error:
            logging.error('Could not save photo galleries (%s)', type(error).__name__)

    def save_homes(self, collection: str, homes: List[Dict]) -> int:
        """Vienna houses and homes outside Vienna stay out of the listings that Vienna prices, rankings and alerts read."""
        writes = []
        for home in homes:
            if not is_valid_listing_data(home, require_purchase_fields=True)[0]:
                continue
            # Read the previous observation before overwriting it. Older imports
            # have no creation date because the URL itself is the document ID.
            fields = {key: {'$literal': value} for key, value in home.items()}
            observation = {'$ifNull': ['$processed_at', home['processed_at']]}
            fields['first_scraped_at'] = {'$ifNull': ['$first_scraped_at', observation]}
            fields['first_seen_estimated'] = {'$ifNull': [
                '$first_seen_estimated', {'$and': ['$processed_at', {'$not': ['$first_scraped_at']}]}]}
            writes.append(pymongo.UpdateOne({'_id': home['url']}, [{'$set': fields}], upsert=True))
        if writes:
            self.db[collection].bulk_write(writes, ordered=False)
        return len(writes)

    def save_price_day(self, summary):
        self.db['sale_price_days'].replace_one({'_id': summary['_id']}, summary, upsert=True)

    def group_purchases(self, *, apply=False):
        rows = self.sale_snapshots()
        groups = property_groups(rows)
        writes = []
        for row in rows:
            key = groups.get(row['_id'])
            if key != row.get('property_id'):
                change = {'$set': {'property_id': key}} if key else {'$unset': {'property_id': ''}}
                writes.append(pymongo.UpdateOne(self._sale_snapshot_filter(row), change))
        saved = 0
        if apply:
            self.collection.create_index('property_id', sparse=True)
            if writes:
                saved = self.collection.bulk_write(writes, ordered=False).matched_count
        return dict(ads=len(rows), linked=len(groups), properties=len(set(groups.values())),
                    updates=len(writes), saved=saved)

    @staticmethod
    def _sale_snapshot_filter(row):
        return {k: row.get(k) for k in ('_id', 'url', 'processed_at', 'price_total', 'price_on_request',
                                        'price_checked_at', 'property_id', 'area_m2', 'unit_number', 'parent_project_id')}

    def confirm_prices(self, confirmed):
        """Checkpoint unchanged prices in batches, independently of full scrape freshness."""
        writes = [pymongo.UpdateOne({**self._sale_snapshot_filter(row), 'listing_status': {'$ne': 'taken'},
                                    'url_is_valid': {'$ne': False}}, {'$set': {'price_checked_at': checked}})
                  for row, checked in confirmed]
        return self.collection.bulk_write(writes, ordered=False).matched_count if writes else 0

    def active_listing_snapshots(self, source_filter=None) -> List[Dict]:
        # The transfer verifier reads the ad's status and revisits reservations.
        # A generic HEAD check must not override those observations.
        query = {"listing_status": {"$ne": "taken"}, "coop_kind": {"$ne": "private_transfer"}}
        if source_filter:
            query["source_enum"] = {"$in": source_filter}
        return list(self.collection.find(query, {
            "url": 1, "builder_url": 1, "source_enum": 1, "processed_at": 1,
            "availability_checked_at": 1, "price_checked_at": 1, "is_genossenschaft": 1, "url_is_valid": 1,
            # Only co-op checks compare the rent. Keep it out of the much larger purchase rows.
            "price_total": {"$cond": [{"$eq": ["$is_genossenschaft", True]}, "$price_total", "$$REMOVE"]},
        }, batch_size=_SNAPSHOT_BATCH_SIZE))

    @staticmethod
    def _legacy_hwb_filter(source: str) -> Dict:
        # A false flag means the current scraper already looked and found no
        # explicit class. Only older observations lack the flag entirely.
        return {
            "hwb_class_verified": None,
            "$or": [{"source_enum": source}, {"source_enum": None, "source": source}],
            # PCRE's $ also accepts a trailing newline. Use the absolute end.
            "url": {"$regex": rf"\A{PURCHASE_DETAIL[source]}\z"},
            "listing_status": {"$ne": "taken"},
            "url_is_valid": {"$ne": False}, "is_genossenschaft": {"$ne": True},
            "coop_kind": {"$ne": "private_transfer"},
            "$nor": [{"url": AUCTION_URL}, {"title": AUCTION_TITLE}],
        }

    def legacy_hwb_snapshots(self, source: str, limit: int, ids=None) -> List[Dict]:
        query = self._legacy_hwb_filter(source)
        if ids is not None:
            query["_id"] = {"$in": ids}
        query["$nor"].append({"hwb_checked_at": {"$gt": datetime.now(timezone.utc) - timedelta(days=1)}})
        # Untried ads first, prioritising the current inventory. Project before
        # sorting so the legacy descriptions and images stay out of memory.
        return list(self.collection.aggregate([
            {"$match": query},
            {"$project": {"url": 1, "processed_at": 1, "hwb_checked_at": 1, "energy_class": 1, "hwb_value": 1}},
            {"$sort": {"hwb_checked_at": 1, "processed_at": -1, "_id": 1}},
            {"$limit": limit},
        ]))

    def record_hwb_check(self, source: str, row: Dict, status: str, certificate: Optional[Certificate]) -> bool:
        """Only modify the HWB fields of the exact purchase observation we read."""
        fields = {"hwb_checked_at": datetime.now(timezone.utc)}
        if status == "verified":
            if not certificate or not certificate.energy_class:
                raise ValueError("An explicit HWB grade is required")
            fields.update(hwb_class_verified=True, energy_class=certificate.energy_class)
            if certificate.hwb_value is not None:
                fields["hwb_value"] = certificate.hwb_value
        elif status == "ungraded":
            fields["hwb_class_verified"] = False
        elif status != "retry":
            raise ValueError("Unexpected HWB check result")
        query = self._legacy_hwb_filter(source)
        for key in ("_id", "url", "processed_at", "hwb_checked_at", "energy_class", "hwb_value"):
            query[key] = row.get(key)
        return self.collection.update_one(query, {"$set": fields}).modified_count == 1

    def known_transfer_ids(self) -> set[str]:
        """Title changes do not make a previously seen ad new, even after withdrawal."""
        rows = self.collection.find({"coop_kind": "private_transfer"}, {"url": 1, "_id": 0})
        return {key for row in rows if (key := transfer_ad_id(row.get("url")))}

    def contribution_references(self):
        """One batch per recheck. Only recently observed, confirmed rentals."""
        now = datetime.now(timezone.utc)
        since = now - timedelta(days=7)
        recent = {"$gte": since.timestamp(), "$lte": now.timestamp()}
        return provider_references(self.collection.find({
            "coop_source": "bautraeger_direct", "coop_kind": "mygewo", "buyable": False,
            "own_funds": {"$gte": 0},
            "$or": [{"provider_terms_checked_at": recent}, {"first_scraped_at": recent}, {"processed_at": recent}],
        }, {k: 1 for k in ("bautraeger", "address", "bezirk", "rooms", "area_m2", "price_total", "own_funds",
                          "coop_source", "coop_kind", "buyable", "listing_status", "url_is_valid", "availability_result",
                          "contribution_estimate_eur", "original_contribution_eur", "comparable_contribution")}))

    def transfer_snapshots(self) -> List[Dict]:
        """Oldest checks first. A reservation can lapse, so revisit it too."""
        return list(self.collection.find({
            "coop_kind": "private_transfer", "listing_status": {"$ne": "taken"},
            "url_is_valid": {"$ne": False}, "url": {"$regex": rf"\A{TRANSFER_DETAIL}\z"},
        }, {"url": 1, "processed_at": 1, "transfer_checked_at": 1, "monthly_rent_eur": 1, "own_funds": 1,
            "contribution_estimate_eur": 1, "original_contribution_eur": 1, "comparable_contribution": 1,
            "abloese_eur": 1})
            .sort([("transfer_checked_at", 1), ("_id", 1)]).limit(250))

    def record_transfer_check(self, row: Dict, status: str, rent: Optional[float],
                              contribution: Optional[float | ContributionEstimate | OriginalContribution | ComparableContribution] = None,
                              abloese: Optional[float] = None) -> bool:
        """Only change the observed version. Never replace a listing or its delivery ledger."""
        if status not in ("active", "sold", "expired", "reserved", "not_transfer"):
            raise ValueError("Unconfirmed transfer status")
        now = datetime.now(timezone.utc)
        fields = {"transfer_checked_at": now, "transfer_status": status}
        if status in ("sold", "expired"):
            fields.update(listing_status="taken", url_is_valid=False, taken_at=now, offline_reason=status)
        if rent is not None:
            if isinstance(rent, bool) or not math.isfinite(rent) or rent <= 0:
                raise ValueError("Invalid monthly rent")
            fields.update(monthly_rent_eur=rent, rent_verified_at=now)
        if isinstance(contribution, ComparableContribution):
            fields.update(own_funds=None, comparable_contribution=asdict(contribution))
        elif isinstance(contribution, ContributionEstimate):
            fields.update(own_funds=None, contribution_estimate_eur=asdict(contribution))
        elif isinstance(contribution, OriginalContribution):
            fields.update(own_funds=None, original_contribution_eur=contribution.amount)
        elif contribution is not None:
            if isinstance(contribution, bool) or not math.isfinite(contribution) or contribution < 0:
                raise ValueError("Invalid contribution")
            fields["own_funds"] = contribution
        if abloese is not None:
            fields["abloese_eur"] = abloese
        elif status in ("active", "not_transfer") and row.get("abloese_eur") is not None:
            fields["abloese_eur"] = None
        if status in ("active", "not_transfer") or contribution is not None:
            # Replace the previous disclosure as a unit, including a withdrawn quote.
            for key in ("own_funds", "contribution_estimate_eur", "original_contribution_eur", "comparable_contribution"):
                if row.get(key) is not None:
                    fields.setdefault(key, None)
        return self.collection.update_one({
            "_id": row["_id"], "url": row["url"], "coop_kind": "private_transfer",
            "listing_status": {"$ne": "taken"}, "url_is_valid": {"$ne": False},
            "processed_at": row.get("processed_at"), "transfer_checked_at": row.get("transfer_checked_at"),
            "monthly_rent_eur": row.get("monthly_rent_eur"), "own_funds": row.get("own_funds"),
            "contribution_estimate_eur": row.get("contribution_estimate_eur"),
            "original_contribution_eur": row.get("original_contribution_eur"),
            "comparable_contribution": row.get("comparable_contribution"),
        }, {"$set": fields}).modified_count == 1

    def hide_invalid(self, criteria: Dict) -> int:
        """Quarantine bad purchase data without applying purchase rules to rentals."""
        # A builder offer still needs a canonical URL. Its monthly rent and
        # listing fields are checked separately by the developer feed.
        eligible = {"$or": [{"coop_source": {"$ne": "bautraeger_direct"}}, {"url": {"$in": [None, ""]}}]}
        return self.collection.update_many(
            {"$and": [criteria, eligible], "coop_kind": {"$ne": "private_transfer"}, "url_is_valid": {"$ne": False}},
            {"$set": {"url_is_valid": False, "invalidated_at": datetime.now(timezone.utc)}}
        ).modified_count

    def invalidate_bad_prices(self) -> int:
        """Validate purchases and rentals with the same context used on insert."""
        candidates = self.collection.find(
            {"url": {"$exists": True, "$nin": [None, ""]}, "url_is_valid": {"$ne": False}},
            {"price_total": 1, "area_m2": 1, "coop_source": 1, "coop_kind": 1,
             "buyable": 1, "processed_at": 1},
        ).limit(1000)
        changed = 0
        for row in candidates:
            if not is_valid_listing_data(row)[0]:
                changed += self.collection.update_one(
                    {"_id": row["_id"], "processed_at": row.get("processed_at"), "url_is_valid": {"$ne": False}},
                    {"$set": {"url_is_valid": False, "invalidated_at": datetime.now(timezone.utc)}}
                ).modified_count
        return changed

    def record_availability(self, batch) -> int:
        """Store only results for the exact snapshot read by the worker. Never advance processed_at."""
        operations = []
        for row, state, checked in batch:
            fields = availability_fields(state, checked)
            query = {key: row.get(key) for key in ('_id', 'url', 'processed_at', 'builder_url', 'url_is_valid',
                                                  'availability_checked_at', 'price_checked_at')}
            query.update(listing_status={'$ne': 'taken'}, coop_kind={'$ne': 'private_transfer'})
            operations.append(pymongo.UpdateOne(query, {'$set': fields}))
        return self.collection.bulk_write(operations, ordered=False).modified_count

    def record_provider_costs(self, row: Dict, costs: Dict) -> int:
        """Costs confirmed on the provider's page for the rent we read there. A new rent needs a new check."""
        return self.collection.update_one({
            "_id": row["_id"], "is_genossenschaft": True, "coop_kind": {"$ne": "private_transfer"},
            "listing_status": {"$ne": "taken"},
            **{key: row.get(key) for key in ("url", "builder_url", "price_total")},
        }, {"$set": {**costs, "provider_checked_at": datetime.now(timezone.utc)}}).modified_count

    def mark_listing_taken(self, url: str, *, checked_at: Optional[datetime] = None,
                           expected_processed_at=...) -> bool:
        """Use the check time for removal. Match the price snapshot to guard against a concurrent scrape."""
        try:
            checked = checked_at if checked_at is not None else datetime.now(timezone.utc)
            query = {"url": url, "listing_status": {"$ne": "taken"}, "coop_kind": {"$ne": "private_transfer"},
                     "$or": [{"availability_checked_at": None}, {"availability_checked_at": {"$lte": checked}}]}
            if expected_processed_at is not ...:
                query['processed_at'] = expected_processed_at
            result = self.collection.update_one(query, {"$set": availability_fields('removed', checked)})
            return result.modified_count > 0
        except Exception as e:
            logging.error(f"❌ mark_listing_taken error for {url}: {e}")
            return False

    def repair_listing_photo(self, row: Dict, verified_url: str) -> bool:
        """Replace only the failed photo observed on this active ad. Never renew the price."""
        try:
            photo = urlsplit(verified_url)
        except ValueError:
            return False
        if (photo.scheme != 'https' or not photo.hostname or not photo.path or photo.username is not None
                or not row.get('image_url') or verified_url == row['image_url']
                or row.get('listing_status') == 'taken' or row.get('url_is_valid') is False):
            return False
        query = {**observation_filter(row), 'url': row['url']}
        return self.collection.update_one(query, {'$set': {
            'image_url': verified_url, 'replaced_image_url': row['image_url'],
        }}).modified_count == 1

    def update_listing_coordinates(self, url: str, geocoded_listing: Dict) -> bool:
        """Update a listing's coordinates after geocoding."""
        try:
            result = self.collection.update_one(
                {"url": url},
                {"$set": {
                    "coordinates": geocoded_listing.get('coordinates'),
                    "coordinate_source": geocoded_listing.get('coordinate_source'),
                    "coordinate_precision_m": geocoded_listing.get('coordinate_precision_m'),
                    "coordinate_precision_basis": geocoded_listing.get('coordinate_precision_basis'),
                    "landmark_hint": geocoded_listing.get('landmark_hint'),
                }}
            )
            return result.modified_count > 0
        except Exception as e:
            logging.error(f"Error updating coordinates: {e}")
            return False

    def save_partial_purchase(self, listing: Dict, reason: str) -> None:
        """Stage a partial record by URL for a detail retry outside the searchable inventory."""
        url = listing.get('url')
        if not isinstance(url, str) or not url or self.db is None:
            return
        source = listing.get('source_enum') or listing.get('source')
        if not source or source == 'unknown':
            # Importers may supply just the URL. Only retry recognized publisher ads.
            source = next((name for name in PURCHASE_SOURCES if retry_detail_url(name, url)), None)
        try:
            partials = self.db['partial_purchases']
            if not getattr(self, '_partial_indexes_ready', False):
                # Only a confirmed, persisted observation can start retry-record expiry.
                partials.create_index('resolved_at', expireAfterSeconds=7 * 86400)
                partials.create_index([('source_enum', 1), ('next_retry_at', 1)])
                self._partial_indexes_ready = True
            fields = ('url', 'title', 'bezirk', 'rooms', 'price_total', 'area_m2')
            partial = {key: listing.get(key) for key in fields}
            now = datetime.now(timezone.utc)
            partial.update(source_enum=getattr(source, 'value', source), reason=reason,
                           observed_at=now, next_retry_at=now + timedelta(days=1))
            partials.update_one({'_id': url_hash(url)}, {
                '$set': partial, '$setOnInsert': {'first_scraped_at': now.timestamp()}, '$unset': {'resolved_at': ''},
            }, upsert=True)
        except (PyMongoError, BSONError, OverflowError) as exc:
            logger.warning("Could not stage partial purchase for %s (%s)", source, type(exc).__name__)

    def claim_partial_purchases(self, source: str, seen_urls: List[str]) -> Iterator[str]:
        """Reserve due URLs for one day. Timeouts and crashes leave each URL eligible again."""
        now = datetime.now(timezone.utc)
        next_retry = now + timedelta(days=1)
        partials = self.db['partial_purchases']
        seen = set(seen_urls)
        for _ in range(partial_retry_limit()):
            row = partials.find_one_and_update(
                {'source_enum': source, 'next_retry_at': {'$lte': now}},
                {'$set': {'next_retry_at': next_retry}}, sort=[('next_retry_at', 1)],
                projection={'url': 1, 'observed_at': 1, 'first_scraped_at': 1})
            if not row:
                return
            # A subsequent run confirms persistence after either a normal scrape or a retry.
            # Do not resolve a newer partial that replaced this one during the check.
            url = detail_link(source, row['url'], absolute=True) if source in PORTALS else row['url']
            if not url:
                continue
            if self.has_purchase_observation(timestamp_seconds(row['observed_at']), [url], source=source):
                first = timestamp_seconds(row.get('first_scraped_at') or row['observed_at'])
                if first:
                    # Carry the earliest partial discovery before expiring its retry record.
                    self.collection.update_one({'url': url, 'source_enum': source, '$or': [
                        {'first_scraped_at': None}, {'first_scraped_at': {'$gt': first, '$lt': 1e12}},
                    ]}, {'$set': {'first_scraped_at': first}})
                partials.update_one(
                    {'_id': row['_id'], 'observed_at': row['observed_at'], 'next_retry_at': next_retry},
                    {'$set': {'resolved_at': now}, '$unset': {'next_retry_at': ''}})
            elif url not in seen:
                yield url

    @staticmethod
    def _observation_windows(since: float, scales=EPOCH_SCALES) -> List[Dict]:
        # MongoDB compares BSON dates separately from numeric epochs.
        until = time.time() + CLOCK_SKEW_SECONDS
        windows = [{'processed_at': {'$gte': since * scale, '$lte': until * scale}}
                   for scale in scales]
        windows.append({'processed_at': {'$gte': datetime.fromtimestamp(since, timezone.utc),
                                         '$lte': datetime.fromtimestamp(until, timezone.utc)}})
        return windows

    def purchase_page(self, source: str) -> int:
        state = self.source_meta_collection.find_one({'_id': 'purchase-pages:' + source}) or {}
        return state.get('next_page', 3)

    def set_purchase_page(self, source: str, next_page: int) -> None:
        self.source_meta_collection.update_one(
            {'_id': 'purchase-pages:' + source}, {'$set': {'next_page': next_page}}, upsert=True)

    def add_purchase_failure(self, source: str) -> int:
        return self.source_meta_collection.find_one_and_update(
            {'_id': 'purchase-failures:' + source}, {'$inc': {'failures': 1}},
            upsert=True, return_document=pymongo.ReturnDocument.AFTER)['failures']

    def clear_purchase_failures(self, source: str) -> None:
        self.source_meta_collection.update_one(
            {'_id': 'purchase-failures:' + source}, {'$set': {'failures': 0}}, upsert=True)

    def record_scan_run(self, doc: Dict) -> None:
        # shortcut: records are never pruned (about 40 a day), add a TTL index if the collection grows
        with pymongo.timeout(5):  # the scan is over; do not hold the job for the client's 30 seconds
            self.db["scan_runs"].insert_one(doc)

    def selected_purchase_snapshots(self, ids: List[ObjectId], *, include_building=False) -> List[Dict]:
        def individual_sale(row):
            source, url = row['source_enum'], row.get('url')
            return isinstance(url, str) and advert_id(source, url) and retry_detail_url(source, url) == url

        if include_building and len(ids) != 1:
            raise ValueError('A building refresh requires one listing ID')
        active = {
            'source_enum': {'$in': ['willhaben', 'immo_kurier', *PORTALS]},
            'url_is_valid': {'$ne': False}, 'listing_status': {'$ne': 'taken'},
            'is_genossenschaft': {'$ne': True}, 'coop_kind': {'$ne': 'private_transfer'},
            'coop_source': {'$ne': 'bautraeger_direct'},
        }
        if include_building:
            active['purchase_reserved'] = {'$ne': True}
        selected = [row for row in self.collection.find({**active, '_id': {'$in': ids}}) if individual_sale(row)]
        if not include_building or not selected:
            return selected

        # A rechecked flat can lose its price points and expose the next stale unit.
        # Only expand a numbered street address. Each ad must still pass its own checks.
        seed = selected[0]
        code = district_code(seed.get('bezirk'))
        entrance = code and match_address(seed.get('address'), code)
        if not entrance or entrance[0] != 'exact':
            return selected
        number = int(code[1:3])
        aliases = [int(code), number, re.compile(rf'^\s*({code}|{number}|{number:02d})\s*$')]
        candidates = {
            **active, '_id': {'$ne': seed['_id']}, 'source_enum': seed['source_enum'], 'bezirk': {'$in': aliases},
            '$or': self._observation_windows(time.time() - 7 * 86400),
        }
        with self.collection.find(candidates).sort([('processed_at', 1), ('_id', 1)]) as rows:
            for row in rows:
                if individual_sale(row) and match_address(row.get('address'), code) == entrance:
                    selected.append(row)
                    if len(selected) == MAX_DETAIL_REFRESH:
                        break
        return selected

    def refresh_purchase_details(self, row: Dict, ad) -> bool:
        """Leave repricing, withdrawals and relists to their normal workers."""
        if (not ad or not is_purchase(vars(ad)) or getattr(ad.source, 'value', ad.source) != row['source_enum']
                or ad.url != row['url'] or ad.validated_url != ad.url
                or re.match(r'^\W*(?:reserviert|verkauft)\b', ad.title or '', re.I)
                or not is_valid_listing_data(vars(ad), require_purchase_fields=True)[0]):
            return False
        checked = observation_seconds(ad.processed_at)
        if (not checked or checked <= max(timestamp_seconds(row.get(k)) or 0 for k in ('processed_at', 'price_checked_at'))
                or (ad.price_on_request is True) != (row.get('price_on_request') is True)
                or ad.price_total != row.get('price_total') or ad.area_m2 != row.get('area_m2')
                or (row.get('bezirk') and ad.bezirk and district_code(row['bezirk']) != district_code(ad.bezirk))
                or any(row.get(k) and getattr(ad, k) and row[k] != getattr(ad, k) for k in ('rooms', 'unit_number'))):
            return False
        body = (ad.purchase_description or ad.description or '').strip()
        if not body or body == ad.title:
            return False
        fields = purchase_tenure_fields(row, vars(ad))
        fields.update(purchase_description=body, processed_at=checked)
        if not row.get('first_scraped_at'):
            fields['first_scraped_at'] = row.get('processed_at') or checked
            fields['first_seen_estimated'] = True
        for key in ('monthly_charges_eur', 'ruecklage_eur_month'):
            if getattr(ad, key) is not None:
                fields[key] = getattr(ad, key)
        match = observation_filter(row)
        match.update({k: row.get(k) for k in ('url', 'source_enum', 'price_total', 'price_on_request', 'area_m2',
                                             'is_genossenschaft', 'coop_kind', 'coop_source', 'purchase_reserved')})
        return bool(self.collection.update_one(match, {'$set': fields}).matched_count)

    def stale_purchase_urls(self, source: str, seen: set, limit: int = 100) -> Iterator[str]:
        """Revisit older ads before the seven-day cutoff. Attempts never renew a price."""
        now = datetime.now(timezone.utc)
        criteria = {
            'source_enum': source, 'url': {'$type': 'string', '$nin': list(seen)},
            'listing_status': {'$ne': 'taken'}, 'url_is_valid': {'$ne': False},
            'is_genossenschaft': {'$ne': True}, 'coop_kind': {'$ne': 'private_transfer'},
            '$nor': [{'url': AUCTION_URL}, {'title': AUCTION_TITLE},
                     {'detail_attempt_at': {'$gt': now - timedelta(days=1)}},
                     *self._observation_windows(now.timestamp() - 5 * 86400)],
        }
        # The scrape workflow is serialized. Guard each claim against a concurrent
        # withdrawal or refresh and put failed attempts behind untried URLs.
        order = [('detail_attempt_at', 1), ('processed_at', 1), ('_id', 1)]
        # Reserve half the budget for offers still searchable but due to age out.
        # Sorting only by oldest first can spend every run on the expired backlog.
        expiring = {**criteria, '$or': self._observation_windows(now.timestamp() - 7 * 86400)}
        rows = list(self.collection.find(expiring, {'url': 1}).sort(order).limit(max(1, limit // 2)))
        if len(rows) < limit:
            rest = {**criteria, '_id': {'$nin': [row['_id'] for row in rows]}}
            rows.extend(self.collection.find(rest, {'url': 1}).sort(order).limit(limit - len(rows)))
        for row in rows:
            claimed = self.collection.update_one(
                {**criteria, '_id': row['_id'], 'url': row['url']},
                {'$set': {'detail_attempt_at': now}})
            if claimed.modified_count:
                yield row['url']

    def has_purchase_observation(self, since: float, urls: Optional[List[str]] = None,
                                 source: Optional[str] = None) -> bool:
        """Check for persisted observations, optionally for a specific source or URL set."""
        windows = self._observation_windows(since)
        query = {
            "$or": windows,
            "url_is_valid": {"$ne": False}, "listing_status": {"$ne": "taken"},
            "is_genossenschaft": {"$ne": True}, "coop_kind": {"$ne": "private_transfer"},
            "area_m2": {"$type": "number"},
            "$nor": [{"url": AUCTION_URL}, {"title": AUCTION_TITLE}],
        }
        if source is not None:
            query["source_enum"] = source
        if urls is not None:
            query["url"] = {"$in": urls}
        # Stop on the first complete purchase without duplicating the validation rules here.
        fields = {"_id": 0, "url": 1, "price_total": 1, "price_on_request": 1, "area_m2": 1}
        with self.collection.find(query, fields).batch_size(10) as rows:
            return any(row.get('url') and is_valid_listing_data(row, require_purchase_fields=True)[0]
                       for row in rows)

    def recently_scraped_urls(self, urls):
        """One indexed lookup per search page. Incomplete and withdrawn ads need a fresh visit."""
        rows = self.collection.find({
            "url": {"$in": urls}, "url_is_valid": {"$ne": False}, "listing_status": {"$ne": "taken"},
        }, {"_id": 0, "url": 1, "processed_at": 1, "price_total": 1, "price_on_request": 1, "area_m2": 1,
            "is_genossenschaft": 1})
        now = time.time()
        cached = set()
        for row in rows:
            observed = timestamp_seconds(row.get("processed_at"))
            if observed is None or not now - 86400 <= observed <= now + CLOCK_SKEW_SECONDS:
                continue
            if row.get("is_genossenschaft") or is_valid_listing_data(row, require_purchase_fields=True)[0]:
                cached.add(row["url"])
        return cached

    def recently_scraped(self, url: str) -> bool:
        return url in self.recently_scraped_urls([url])

    def listing_exists(self, url: str) -> bool:
        try:
            return self.collection.find_one({"url": url}) is not None
        except pymongo.errors.OperationFailure as e:
            if "authentication" in str(e).lower() or "unauthorized" in str(e).lower():
                print(f"MongoDB query error: command find requires authentication, full error: {e}")
            else:
                print(f"MongoDB query error: {e}")
            return False
        except Exception as e:
            print(f"MongoDB query error: {e}")
            return False

    def mark_sent(self, url: str) -> bool:
        """Mark a listing as sent to Telegram with timestamp. True if a doc matched.

        `matched_count` used to be ignored, so a url with no document — which is
        exactly what the co-op duplicate/invalid upsert paths leave behind — wrote
        nothing and still logged success. Report the miss instead of inventing one."""
        try:
            from datetime import datetime
            sent_timestamp = datetime.now().timestamp()
            result = self.collection.update_one(
                {"url": url},
                {"$set": {
                    "sent_to_telegram": True,
                    "sent_to_telegram_at": sent_timestamp
                }}
            )
            if not getattr(result, "matched_count", 0):
                logging.error(f"❌ mark_sent matched no listing document: {url}")
                return False
            logging.info(f"✅ Marked listing as sent to Telegram: {url}")
            return True
        except pymongo.errors.OperationFailure as e:
            if "authentication" in str(e).lower() or "unauthorized" in str(e).lower():
                logging.warning(f"⚠️  MongoDB authentication required, skipping update: {e}")
            else:
                logging.error(f"MongoDB update error: {e}")
            return False
        except Exception as e:
            logging.error(f"MongoDB update error: {e}")
            return False

    def claim_listing_delivery(self, url: str, fingerprint: str,
                               channel: str = "vienna",
                               *, claim_token: str,
                               lease_seconds: Optional[int] = 300) -> bool:
        prefix = _validate_listing_delivery_channel(channel)
        if (
            getattr(self, "collection", None) is None
            or not _valid_listing_delivery_identity(url, fingerprint)
            or not _valid_listing_delivery_claim_token(claim_token)
        ):
            return False
        try:
            now = time.time()
            source_route = channel in NON_EXPIRING_DELIVERY_CHANNELS
            update_set = {
                f"{prefix}.state": "claimed",
                f"{prefix}.claimed_at": now,
                f"{prefix}.claim_token": claim_token,
            }
            if not source_route:
                update_set[f"{prefix}.claim_until"] = now + (lease_seconds or 300)
            row = self.collection.find_one_and_update(
                _listing_delivery_query(
                    url, fingerprint, prefix, non_expiring=source_route
                ),
                {"$set": update_set},
                return_document=pymongo.ReturnDocument.AFTER,
            )
            return row is not None
        except pymongo.errors.PyMongoError as e:
            logger.error(f"MongoDB {channel} listing delivery claim failed: {e}")
            return False
        except Exception as e:
            logger.error(f"Unexpected {channel} listing delivery claim failure: {e}")
            return False

    def release_listing_delivery(self, url: str, fingerprint: str,
                                 channel: str = "vienna",
                                 *, claim_token: str) -> bool:
        prefix = _validate_listing_delivery_channel(channel)
        if (
            getattr(self, "collection", None) is None
            or not _valid_listing_delivery_identity(url, fingerprint)
            or not _valid_listing_delivery_claim_token(claim_token)
        ):
            return False
        try:
            result = self.collection.update_one(
                _claimed_listing_delivery_query(
                    url, fingerprint, prefix, claim_token
                ),
                {"$set": {f"{prefix}.state": "failed"},
                 "$unset": {
                     f"{prefix}.claim_until": "",
                     f"{prefix}.claimed_at": "",
                     f"{prefix}.claim_token": "",
                 }},
            )
            return result.modified_count > 0
        except pymongo.errors.PyMongoError as e:
            logger.error(f"MongoDB {channel} listing delivery release failed: {e}")
            return False
        except Exception as e:
            logger.error(
                f"Unexpected {channel} listing delivery release failure: {e}"
            )
            return False

    def mark_listing_delivery_sent(self, url: str, fingerprint: str,
                                   channel: str = "vienna",
                                   *, claim_token: str) -> bool:
        prefix = _validate_listing_delivery_channel(channel)
        if (
            getattr(self, "collection", None) is None
            or not _valid_listing_delivery_identity(url, fingerprint)
            or not _valid_listing_delivery_claim_token(claim_token)
        ):
            return False
        try:
            now = time.time()
            result = self.collection.update_one(
                _claimed_listing_delivery_query(
                    url, fingerprint, prefix, claim_token
                ),
                {"$set": {
                    f"{prefix}.state": "sent",
                    f"{prefix}.sent_at": now,
                    "sent_to_telegram": True,
                    "sent_to_telegram_at": now,
                }, "$unset": {
                    f"{prefix}.claim_until": "",
                    f"{prefix}.claim_token": "",
                }},
            )
            return result.modified_count > 0
        except pymongo.errors.PyMongoError as e:
            logger.error(f"MongoDB {channel} listing delivery marker failed: {e}")
            return False
        except Exception as e:
            logger.error(
                f"Unexpected {channel} listing delivery marker failure: {e}"
            )
            return False

    def quarantine_listing_delivery(self, url: str, fingerprint: str,
                                    channel: str = "vienna",
                                    *, claim_token: str) -> bool:
        prefix = _validate_listing_delivery_channel(channel)
        if (
            getattr(self, "collection", None) is None
            or not _valid_listing_delivery_identity(url, fingerprint)
            or not _valid_listing_delivery_claim_token(claim_token)
        ):
            return False
        try:
            now = time.time()
            result = self.collection.update_one(
                _claimed_listing_delivery_query(
                    url, fingerprint, prefix, claim_token
                ),
                {"$set": {
                    f"{prefix}.state": "uncertain",
                    f"{prefix}.uncertain_at": now,
                }, "$unset": {
                    f"{prefix}.claim_until": "",
                    f"{prefix}.claim_token": "",
                }},
            )
            return result.modified_count > 0
        except pymongo.errors.PyMongoError as e:
            logger.error(f"MongoDB {channel} listing delivery quarantine failed: {e}")
            return False
        except Exception as e:
            logger.error(
                f"Unexpected {channel} listing delivery quarantine failure: {e}"
            )
            return False

    def mark_listings_sent(self, listings: List[Dict]) -> float:
        """Mark listings as sent to Telegram before sending them. Return the time used as marker.

        Raises:
            PyMongoError: The marker was not saved, so a later report could repeat these homes.
        """
        marked_at = time.time()
        urls = [listing['url'] for listing in listings if listing.get('url')]
        if not urls:
            return marked_at
        try:
            marked = self.collection.update_many(
                {"url": {"$in": urls}},
                {"$set": {"sent_to_telegram": True, "sent_to_telegram_at": marked_at}},
            ).matched_count
        except Exception:
            # Only the answer may have been lost. Undo the marker, or these homes would be skipped unseen.
            try:
                self.restore_sent_markers(listings, marked_at)
            except Exception as e:
                logging.error(f"Could not undo the sent marker of {urls}: {e}")
            raise
        logging.info(f"✅ Marked {marked} listings as sent to Telegram")
        if marked < len(urls):
            logging.warning(f"⚠️ Only {marked}/{len(urls)} listings marked as sent (some may not exist)")
        return marked_at

    def restore_sent_markers(self, listings: List[Dict], marked_at: float) -> None:
        """Put back the markers these listings were read with, unless another process has marked them since."""
        fields = ('sent_to_telegram', 'sent_to_telegram_at')
        writes = []
        for listing in listings:
            kept = {field: listing[field] for field in fields if field in listing}
            gone = {field: '' for field in fields if field not in listing}
            writes.append(pymongo.UpdateOne({'url': listing.get('url'), 'sent_to_telegram_at': marked_at}, {
                **({'$set': kept} if kept else {}), **({'$unset': gone} if gone else {})}))
        if writes:
            self.collection.bulk_write(writes, ordered=False)

    def mark_url_invalid(self, url: str) -> None:
        """Mark a listing URL as invalid/broken so future runs skip it."""
        try:
            from datetime import datetime
            if not url or not self.client:
                return
            result = self.collection.update_one(
                {"url": url},
                {"$set": {
                    "url_is_valid": False,
                    "url_invalidated_at": datetime.now().timestamp()
                }}
            )
            if result.modified_count > 0:
                logging.debug(f"Marked URL as invalid: {url}")
        except Exception as e:
            logging.warning(f"Failed to mark URL invalid in MongoDB: {e}")

    def get_source_meta(self, source: str) -> Dict:
        """Conditional-GET metadata for a coop adapter: {etag, last_modified, page_hash}.
        Returns {} when unknown or on error (caller then does an unconditional GET)."""
        try:
            doc = self.source_meta_collection.find_one({"source": source})
            if not doc:
                return {}
            return {k: doc.get(k) for k in ("etag", "last_modified", "page_hash")
                    if doc.get(k) is not None}
        except Exception as e:
            logging.warning(f"get_source_meta({source}) failed: {e}")
            return {}

    def set_source_meta(self, source: str, etag: Optional[str] = None,
                        last_modified: Optional[str] = None,
                        page_hash: Optional[str] = None) -> None:
        """Upsert conditional-GET metadata for a coop adapter. Only non-None
        fields are written, so a 304 (no new headers) never clobbers a good ETag."""
        try:
            update = {k: v for k, v in
                      (("etag", etag), ("last_modified", last_modified),
                       ("page_hash", page_hash)) if v is not None}
            if not update:
                return
            self.source_meta_collection.update_one(
                {"source": source}, {"$set": update}, upsert=True)
        except Exception as e:
            logging.warning(f"set_source_meta({source}) failed: {e}")

    def _recently_sent(self, days: int) -> List[Dict]:
        """Ads sent to Telegram in the last N days, with the facts that identify the home on another portal."""
        try:
            sent = [row for row in self.collection.find(
                {"sent_to_telegram": True, "sent_to_telegram_at": {"$gte": time.time() - days * 86400}},
                {field: 1 for field in ("url", "title", "bezirk", "price_total", "area_m2", "rooms",
                                        "source_enum", "source", "unit_number")},
            ) if row.get('url')]
        except Exception as e:
            # An empty answer would let a report repeat homes it has already sent.
            logging.error(f"MongoDB query error: {e}")
            raise
        logging.info(f"📋 Found {len(sent)} listings sent to Telegram in last {days} days")
        return sent

    def get_recently_sent_listings(self, days: int = 7) -> List[str]:
        """Get URLs of listings sent to Telegram in the last N days"""
        return [row['url'] for row in self._recently_sent(days)]

    def get_unsent_listings(self):
        try:
            return list(self.collection.find({"sent_to_telegram": {"$ne": True}}))
        except pymongo.errors.OperationFailure as e:
            if "authentication" in str(e).lower() or "unauthorized" in str(e).lower():
                print(f"⚠️  MongoDB authentication required, returning empty list: {e}")
                return []
            else:
                print(f"MongoDB query error: {e}")
                return []
        except Exception as e:
            print(f"MongoDB query error: {e}")
            return []

    def get_listing(self, url: str) -> Optional[Dict]:
        try:
            return self.collection.find_one({"url": url})
        except pymongo.errors.OperationFailure as e:
            if "authentication" in str(e).lower() or "unauthorized" in str(e).lower():
                print(f"⚠️  MongoDB authentication required, returning None: {e}")
                return None
            else:
                print(f"MongoDB query error: {e}")
                return None
        except Exception as e:
            print(f"MongoDB query error: {e}")
            return None

    def get_listings_by_urls(self, urls: List[str]) -> Optional[Dict[str, Dict]]:
        """Return matching listing documents keyed by URL.

        An empty map means the query succeeded with no matches; ``None`` means
        the lookup failed and must not be treated as evidence of new listings.
        """
        unique_urls = []
        seen = set()
        for url in urls or []:
            if url and url not in seen:
                seen.add(url)
                unique_urls.append(url)
        if not unique_urls:
            return {}
        try:
            return {
                doc["url"]: doc
                for doc in self.collection.find({"url": {"$in": unique_urls}})
                if doc.get("url")
            }
        except Exception as e:
            logger.error(f"MongoDB batch listing query error: {e}")
            return None
    
    def _paid_alert_scope(self) -> Dict:
        """Check the current subscription on every poll, including retries.
        A numbered spot can be resold. Its reservation is never reused.
        """
        reservations = self.db["mcp_seats"].distinct("reservation", {
            "state": "active", "paid_until": {"$gt": datetime.now(timezone.utc)},
        })
        return {"pro_reservation": {"$in": [r for r in reservations if isinstance(r, str) and r]}}

    def _deliverable_scope(self) -> Dict:
        """Paid alerts, plus free ones whose email owner confirmed them."""
        return {"$or": [self._paid_alert_scope(), {"free": True, "confirmed": True}]}

    def get_active_alerts(self, kind) -> List[Dict]:
        """Alert subscriptions with at least one usable delivery channel.

        `kind` accepts a string or a list of kinds. A list containing `None` is
        intentional: through the existing MongoDB `$in` query, it also matches
        legacy subscriptions whose `kind` field is missing or null.

        The poller watches both the legacy 'coop_private' feed and the newer
        'keyword' feed in one query.

        Unconfirmed email-only subscriptions are excluded: anyone can type
        someone else's address into the form, so an unconfirmed one must never be
        delivered to. A valid Telegram chat id is independently usable, including
        while the email half of a mixed alert awaits confirmation."""
        kinds = [kind] if isinstance(kind, str) else list(kind)
        try:
            return list(self.db["alert_subscriptions"].find(
                {
                    "kind": {"$in": kinds},
                    "$and": [self._deliverable_scope(), {"$or": [
                        {"telegram_chat_id": {
                            "$exists": True, "$nin": [None, ""]}},
                        {"email": {"$exists": True, "$nin": [None, ""]},
                         "confirmed": True},
                    ]}],
                }))
        except Exception as e:
            # An alert lookup failure must not abort a poll — the scrape and the
            # upserts that feed the website still have to run.
            print(f"MongoDB alert query error: {e}")
            return []

    def get_alert_subscriptions(self, kind) -> List[Dict]:
        """Every paid subscription of these kinds, deliverable or not.

        `get_active_alerts` answers "who can we deliver to" and therefore drops
        an alert whose only address is unconfirmed. The co-op CHANNEL needs the
        complete set so `run_coop` can apply its explicit owner allowlist and
        verification policy without changing private delivery."""
        kinds = [kind] if isinstance(kind, str) else list(kind)
        try:
            return list(self.db["alert_subscriptions"].find(
                {**self._paid_alert_scope(), "kind": {"$in": kinds}}))
        except Exception as e:
            # Same rule as get_active_alerts: never abort the poll that feeds
            # the website over an alert lookup.
            logger.error(f"MongoDB alert subscription query error: {e}")
            return []

    # --- alert delivery ledger -------------------------------------------------
    #
    # Why a ledger at all: delivery used to be driven from the in-memory list of
    # listings a poll had just seen. A poll dying between the Mongo upsert and
    # the Telegram send lost that ad permanently — the next poll no longer
    # considered it new, so nobody was told and nothing recorded the loss.

    def ensure_delivery_index(self) -> bool:
        """The unique index is what makes `claim_delivery` a real claim.

        Without it two concurrent polls both read "no row" and both send."""
        try:
            self.db["alert_deliveries"].create_index(
                [("alert_id", 1), ("url_hash", 1)], unique=True)
            return True
        except pymongo.errors.PyMongoError as e:
            logger.error(f"MongoDB delivery index setup failed: {e}")
            return False
        except Exception as e:
            logger.error(f"Unexpected delivery index setup failure: {e}")
            return False

    def _earlier_claims(self, key: str, unit=None) -> Tuple[Optional[str], List[str], List[str]]:
        """What this flat may already be claimed under: (shared key, own keys, links).

        Claims once used the xsrc fingerprint, which several flats can share. Such
        a claim counts only when it also carries one of this flat's links."""
        group = compute_xsrc_fingerprint(unit) if unit is not None else key
        links = [getattr(unit, "builder_url", None), getattr(unit, "url", None)]
        keys = []
        if self.collection is not None:
            for row in self.collection.find({"content_fingerprint_xsrc": group}):
                if unit is not None and not same_unit(row, unit):
                    continue
                url = row.get("url")
                if isinstance(url, str) and url:
                    keys.append(url_hash(url))
                links += [url, row.get("builder_url")]
                if unit_link(row):
                    keys.append(unit_key(group, unit_link(row)))
        links = [link for link in dict.fromkeys(links) if isinstance(link, str) and link]
        return (group if group != key else None), keys, links

    def claim_delivery(self, alert_id, url_hash: str,
                       chat_id: Optional[str] = None,
                       message: Optional[str] = None,
                       email: Optional[str] = None,
                       email_subject: Optional[str] = None,
                       email_body: Optional[str] = None,
                       delivery_fingerprint: Optional[str] = None,
                       legacy_delivery_url_hash: Optional[str] = None,
                       unit=None) -> bool:
        """Take ownership of one (alert, ad) delivery. True if we now own it.

        False means another poll already claimed it — including a poll that
        claimed it and then died. That case is recovered by
        `stale_pending_deliveries`, not by re-claiming here, because a blind
        re-claim would double-send every ad on every poll.

        `chat_id` and `message` are stored so a retry can send from the row
        alone. Without them, recovering a lost delivery would need a
        url_hash -> listing reverse lookup that this schema does not support.
        Email content is stored for the same reason. An unconfigured channel is
        marked sent at claim time so a row becomes sent only after every
        configured channel succeeds. When ``delivery_fingerprint`` is present,
        existing URL-keyed rows for the canonical listing are also treated as
        claimed during the key transition. ``legacy_delivery_url_hash`` covers
        a current URL whose listing row has not been indexed yet. ``unit`` is the
        co-op listing, needed to find claims made under an older key."""
        try:
            legacy_hashes = ([legacy_delivery_url_hash]
                             if legacy_delivery_url_hash else [])
            group, links = None, []
            if delivery_fingerprint:
                group, earlier, links = self._earlier_claims(delivery_fingerprint, unit)
                for legacy_hash in earlier:
                    if legacy_hash not in (url_hash, *legacy_hashes):
                        legacy_hashes.append(legacy_hash)

            delivery = {
                "alert_id": alert_id,
                "url_hash": url_hash,
                "chat_id": chat_id,
                "message": message,
                "email": email,
                "email_subject": email_subject,
                "email_body": email_body,
                "telegram_sent": not bool(chat_id),
                "email_sent": not bool(email),
                "status": "pending",
                "created_at": datetime.now(timezone.utc),
            }
            claim_keys = [url_hash, *legacy_hashes]
            claim_filter = {
                "alert_id": alert_id,
                "url_hash": (claim_keys[0] if len(claim_keys) == 1
                              else {"$in": claim_keys}),
            }
            if group and links:
                # The stored message is the only record of which flat an older claim was for.
                forms = {form.rstrip('/') for link in links for form in (link, html.escape(link, quote=False))}
                sent = {"$regex": f"(?:{'|'.join(map(re.escape, sorted(forms)))})(?![\\w-])"}
                claim_filter = {"alert_id": alert_id, "$or": [
                    {"url_hash": claim_filter["url_hash"]},
                    {"url_hash": group, "$or": [{"message": sent}, {"email_body": sent}]},
                ]}
            existing = self.db["alert_deliveries"].find_one_and_update(
                claim_filter,
                {"$setOnInsert": delivery},
                upsert=True,
                return_document=pymongo.ReturnDocument.BEFORE,
            )
            # With BEFORE, Mongo returns None only for the document this call
            # inserted. The whole alias check and claim are one atomic command.
            return existing is None
        except pymongo.errors.DuplicateKeyError:
            # DuplicateKeyError is the expected path here, not an error.
            return False
        except pymongo.errors.PyMongoError as e:
            logger.error(f"MongoDB delivery claim failed: {e}")
            return False
        except Exception as e:
            logger.error(f"Unexpected delivery claim failure: {e}")
            return False

    @staticmethod
    def _delivery_channel_fields(channel: str) -> Tuple[str, str, str]:
        fields = {
            "telegram": ("telegram_sent", "telegram_lease_until", "chat_id"),
            "email": ("email_sent", "email_lease_until", "email"),
        }.get(channel)
        if not fields:
            raise ValueError(f"unknown delivery channel: {channel}")
        return fields

    @staticmethod
    def _other_channel_complete_expression(channel: str) -> Dict:
        if channel == "telegram":
            destination_field, sent_field = "email", "email_sent"
        elif channel == "email":
            destination_field, sent_field = "chat_id", "telegram_sent"
        else:
            raise ValueError(f"unknown delivery channel: {channel}")
        return {
            "$or": [
                {"$in": [
                    {"$ifNull": [f"${destination_field}", ""]},
                    ["", None],
                ]},
                {"$eq": [
                    {"$ifNull": [f"${sent_field}", False]},
                    True,
                ]},
            ]
        }

    def claim_pending_delivery_channel(self, alert_id, url_hash: str,
                                       channel: str,
                                       lease_seconds: int = 60) -> bool:
        sent_field, lease_field, destination_field = (
            self._delivery_channel_fields(channel)
        )
        now = datetime.now(timezone.utc)
        try:
            row = self.db["alert_deliveries"].find_one_and_update(
                {
                    "alert_id": alert_id,
                    "url_hash": url_hash,
                    "status": "pending",
                    sent_field: {"$ne": True},
                    destination_field: {"$exists": True, "$nin": [None, ""]},
                    "$or": [
                        {lease_field: {"$exists": False}},
                        {lease_field: None},
                        {lease_field: {"$lte": now}},
                    ],
                },
                {"$set": {
                    lease_field: now + timedelta(seconds=lease_seconds),
                }},
                return_document=pymongo.ReturnDocument.AFTER,
            )
            return row is not None
        except pymongo.errors.PyMongoError as e:
            logger.error(f"MongoDB {channel} delivery lease failed: {e}")
            return False
        except Exception as e:
            logger.error(f"Unexpected {channel} delivery lease failure: {e}")
            return False

    def release_delivery_channel(self, alert_id, url_hash: str,
                                 channel: str) -> bool:
        _, lease_field, _ = self._delivery_channel_fields(channel)
        try:
            self.db["alert_deliveries"].update_one(
                {"alert_id": alert_id, "url_hash": url_hash},
                {"$unset": {lease_field: ""}},
            )
            return True
        except pymongo.errors.PyMongoError as e:
            logger.error(f"MongoDB {channel} delivery lease release failed: {e}")
            return False
        except Exception as e:
            logger.error(
                f"Unexpected {channel} delivery lease release failure: {e}"
            )
            return False

    def mark_delivery_sent(self, alert_id, url_hash: str) -> bool:
        try:
            self.db["alert_deliveries"].update_one(
                {"alert_id": alert_id, "url_hash": url_hash},
                {"$set": {"status": "sent",
                          "sent_at": datetime.now(timezone.utc)}})
            return True
        except Exception as e:
            logger.error(f"MongoDB legacy delivery marker failed: {e}")
            return False

    def mark_delivery_channel_sent(self, alert_id, url_hash: str,
                                   channel: str) -> bool:
        field, lease_field, destination_field = (
            self._delivery_channel_fields(channel)
        )
        other_complete = self._other_channel_complete_expression(channel)
        marked_at = datetime.now(timezone.utc)
        try:
            row = self.db["alert_deliveries"].find_one_and_update(
                {"alert_id": alert_id, "url_hash": url_hash,
                 destination_field: {"$exists": True, "$nin": [None, ""]}},
                [
                    {"$set": {field: True}},
                    {"$unset": lease_field},
                    {"$set": {
                        "status": {"$cond": [
                            other_complete, "sent", "$status"
                        ]},
                        "sent_at": {"$cond": [
                            other_complete, marked_at, "$sent_at"
                        ]},
                    }},
                ],
                return_document=pymongo.ReturnDocument.AFTER,
            )
            if not row:
                return False
            return True
        except pymongo.errors.PyMongoError as e:
            logger.error(f"MongoDB {channel} delivery marker failed: {e}")
            return False
        except Exception as e:
            logger.error(f"Unexpected {channel} delivery marker failure: {e}")
            return False

    def stale_pending_deliveries(self, older_than_minutes: int = 1) -> List[Dict]:
        """Claimed-but-never-sent deliveries, i.e. polls that died mid-send.

        The one-minute age cutoff is just beyond the 60-second per-channel lease,
        so a poll does not retry a row another poll is still sending while failed
        deliveries become eligible on the next poll."""
        cutoff = datetime.now(timezone.utc) - timedelta(minutes=older_than_minutes)
        try:
            # A stored message must not outlive its alert or paid membership.
            ids = self.db["alert_subscriptions"].distinct("_id", self._deliverable_scope())
            return list(self.db["alert_deliveries"].find(
                {"status": "pending", "created_at": {"$lt": cutoff}, "alert_id": {"$in": ids}}))
        except Exception as e:
            print(f"MongoDB pending delivery query error: {e}")
            return []

    # --- co-op channel send ledger ---------------------------------------------
    #
    # Separate from `alert_deliveries` because it answers a different question:
    # "has this UNIT ever gone out on this CHANNEL", not "has this (alert, ad)
    # pair been delivered". It is also deliberately independent of the listings
    # collection. The channel used to gate on `get_listing(url).sent_to_telegram`,
    # but `upsert_coop_listing` returns without creating a doc at that url on its
    # duplicate and invalid paths, so the gate had nothing to read and the same
    # unit went out on every minutely poll.

    def ensure_channel_send_index(self) -> bool:
        """The unique index is what makes `claim_channel_send` a real claim.

        False means "do not send at all": without it two polls both read
        "no row" and both send, which is the spam this ledger exists to stop."""
        try:
            self.db["coop_channel_sends"].create_index(
                [("chat_id", 1), ("dedup_key", 1)], unique=True)
            return True
        except pymongo.errors.PyMongoError as e:
            logger.error(f"MongoDB coop channel send index setup failed: {e}")
            return False
        except Exception as e:
            logger.error(f"Unexpected coop channel send index failure: {e}")
            return False

    def claim_channel_send(self, chat_id: str, dedup_key: str, url: str, unit=None) -> bool:
        """Take ownership of one (channel, unit) broadcast. True if we now own it.

        Insert BEFORE the send, so a crash mid-send costs one missed unit rather
        than an unbounded repeat. Any write failure is a refusal, not a send:
        silence is recoverable, a message per minute is not."""
        try:
            # Older claims may be the only trace of a send after a failed upsert.
            # The unique insert below still arbitrates concurrent claims.
            if dedup_key.startswith("willhaben:") and (ad_id := transfer_ad_id(url)):
                if self.db["coop_channel_sends"].find_one({
                    "chat_id": chat_id, "url": {"$regex": rf"\A{TRANSFER_SLUG}{ad_id}/?(?:[?#].*)?\z"},
                }, {"_id": 1}):
                    return False
            if unit is not None:
                group, keys, links = self._earlier_claims(dedup_key, unit)
                earlier = [{"dedup_key": {"$in": keys}}]
                if group:
                    earlier.append({"dedup_key": group, "url": {"$in": links}})
                if self.db["coop_channel_sends"].find_one({"chat_id": chat_id, "$or": earlier}, {"_id": 1}):
                    return False
            self.db["coop_channel_sends"].insert_one({
                "chat_id": chat_id,
                "dedup_key": dedup_key,
                "url": url,
                "sent": False,
                "claimed_at": datetime.now(timezone.utc),
                "sent_at": None,
            })
            return True
        except pymongo.errors.DuplicateKeyError:
            # Expected: the unit already went out on this channel.
            return False
        except pymongo.errors.PyMongoError as e:
            logger.error(f"MongoDB coop channel send claim failed: {e}")
            return False
        except Exception as e:
            logger.error(f"Unexpected coop channel send claim failure: {e}")
            return False

    def mark_channel_send_sent(self, chat_id: str, dedup_key: str) -> bool:
        try:
            result = self.db["coop_channel_sends"].update_one(
                {"chat_id": chat_id, "dedup_key": dedup_key},
                {"$set": {"sent": True,
                          "sent_at": datetime.now(timezone.utc)}})
            return bool(getattr(result, "matched_count", 0))
        except Exception as e:
            logger.error(f"MongoDB coop channel send marker failed: {e}")
            return False

    def seed_channel_send(self, chat_id: str, dedup_key: str, url: str) -> bool:
        """Record a unit as already broadcast, without sending it.

        Used once at cutover so the existing inventory does not flood the
        channels. False means a row was already there — the whole point of
        making the seed re-runnable."""
        try:
            self.db["coop_channel_sends"].insert_one({
                "chat_id": chat_id,
                "dedup_key": dedup_key,
                "url": url,
                "sent": True,
                "claimed_at": datetime.now(timezone.utc),
                "sent_at": None,          # never actually sent, only suppressed
                "seeded": True,
            })
            return True
        except pymongo.errors.DuplicateKeyError:
            return False
        except Exception as e:
            logger.error(f"MongoDB coop channel send seed failed: {e}")
            return False

    def get_coop_listings_for_seed(self) -> List[Dict]:
        """Every stored co-op unit, as the seed's key derivation needs it.

        Mirrors `run_coop.is_coop_listing`: a unit qualifies through its
        Genossenschaft flag, its channel kind, or its mygewo URL. Missing any of
        the three would leave that slice of the inventory unseeded, i.e. free to
        flood on the first poll."""
        try:
            return list(self.collection.find(
                {"$or": [
                    {"is_genossenschaft": True},
                    {"coop_kind": {"$exists": True, "$nin": [None, ""]}},
                    {"url": {"$regex": r"mygewo\.at"}},
                ]},
                {"url": 1, "coop_kind": 1, "coop_source": 1, "builder_url": 1, "content_fingerprint_xsrc": 1, "bautraeger": 1,
                 "address": 1, "area_m2": 1, "rooms": 1},
            ))
        except Exception as e:
            logger.error(f"MongoDB co-op seed query failed: {e}")
            return []

    def release_channel_send(self, chat_id: str, dedup_key: str) -> bool:
        """Drop the claim after a failed send so the next poll can retry.

        Without this a transient Telegram error would suppress the unit forever."""
        try:
            result = self.db["coop_channel_sends"].delete_one(
                {"chat_id": chat_id, "dedup_key": dedup_key})
            return bool(getattr(result, "deleted_count", 0))
        except Exception as e:
            logger.error(f"MongoDB coop channel send release failed: {e}")
            return False

    def get_top_listings(self, limit: int = 5, min_score: float = 0.0, days_old: int = 7,
                        excluded_districts: List[str] = None, min_rooms: float = 0.0,
                        exclude_recently_sent: bool = True, recently_sent_days: int = 7,
                        profile: Optional[str] = "default", max_price: float = None, max_monthly: float = None,
                        location_preferences: Dict = None) -> List[Dict]:
        """
        Get top listings from MongoDB sorted by score with additional filters.

        Args:
            limit: Maximum number of listings to return
            min_score: Minimum score threshold
            days_old: Only include listings from last N days
            excluded_districts: List of district codes to exclude (e.g., ["1100", "1160"])
            min_rooms: Minimum number of rooms required
            exclude_recently_sent: Whether to exclude listings sent to Telegram in recent days
            recently_sent_days: Number of days to look back for recently sent listings
            profile: The active buyer profile. The default uses verified walking routes.
            max_price, max_monthly: Optional explicit affordability limits.
            location_preferences: District and Grätzl levels for the default profile.

        Returns:
            List of listing dictionaries sorted by score (highest first)

        Raises:
            PyMongoError: The query failed, which is not the same as finding no listings.
        """
        try:
            if not self.client:
                logging.error("MongoDB client not connected")
                return []

            sent = self._recently_sent(recently_sent_days) if exclude_recently_sent else []
            recent = {row['url'] for row in sent}
            excluded = {district_code(code) for code in excluded_districts or []}
            # Match the search window and eligible observations before deduplicating.
            query = {
                "$or": self._observation_windows(time.time() - days_old * 86400, (1, 1000)),
                "listing_status": {"$ne": "taken"}, "url_is_valid": {"$ne": False},
                "purchase_reserved": {"$ne": True}, "is_genossenschaft": {"$ne": True},
                "coop_kind": {"$ne": "private_transfer"}, "area_m2": {"$gt": 0},
                "$and": [{"$or": [{"price_total": {"$gt": 0}}, {"price_total": None, "price_on_request": True}]}],
            }
            if profile is None:  # Bound outreach only after its existing selection filters.
                aliases = list(excluded)
                for code in excluded:
                    if code.isdigit():
                        aliases.append(int(code))
                    aliases.append(re.compile(rf"^\s*{re.escape(code)}\s*$"))
                    if re.fullmatch(r"1(0[1-9]|1\d|2[0-3])0", code):
                        number = int(code[1:3])
                        aliases.extend((number, re.compile(rf"^\s*({number}|{number:02d})\s*$")))
                query.update(score={"$gte": min_score}, url={"$nin": list(recent)}, bezirk={"$nin": aliases})
                if min_rooms:
                    query["$and"].append({"$or": [{"rooms": {"$gte": min_rooms}}, {"rooms": None}]})
                cursor = self.db.listings.find(query).sort([("score", -1), ("processed_at", -1)]).limit(limit * 3)
            else:
                # Whole ads exceed the server's 32 MB sort limit, so order them here. distinct_purchases
                # sorts by normalised observation time, preserving this tie order.
                cursor = list(self.db.listings.find(query, batch_size=_SNAPSHOT_BATCH_SIZE))
                for field, newest_first in (("_id", True), ("price_checked_at", True), ("source_enum", False)):
                    cursor.sort(key=lambda row: _bson_sort_key(row.get(field)), reverse=newest_first)
            purchases = distinct_purchases(cursor)
            adverts = {}
            if profile is not None:
                # Compare the advertised sizes, before the report corrects them.
                purchases = list(purchases)
                adverts = {row.get('url'): advert_key(row) for row in purchases}
                purchases = map(with_verified_living_area, purchases)
            listings = [row for row in purchases
                        if not has_price_on_request(row) and is_valid_listing_data(row, require_purchase_fields=True)[0]]
            if profile == 'default':
                rank_purchases(listings, location_preferences or {})
            filtered = []
            for row in listings:
                if row.get('url') in recent or district_code(row.get('bezirk')) in excluded:
                    continue
                if min_rooms and row.get('rooms') is not None and row['rooms'] < min_rooms:
                    continue
                if max_price is not None and row['price_total'] > max_price:
                    continue
                if not is_valid_listing(row, skip_rental_filter=profile == 'prime_new_build'):
                    continue
                if profile and profile != 'default':
                    value = (row.get('scores') or {}).get(profile)
                    if row.get('scores_version') != SCORES_VERSION or not valid_score(value):
                        value = score_profile(normalize_profile_inputs(dict(row)), profile)
                    row['score'] = value
                if row['score'] < min_score:
                    continue
                add_monthly_payment_calculation(row)
                if max_monthly is not None and round(row['monthly_payment']['total_monthly'], 2) > max_monthly:
                    continue
                filtered.append(row)
            filtered.sort(key=lambda row: row['score'], reverse=True)
            if profile is not None:
                filtered = without_repeated_homes(filtered, sent, key=lambda row: adverts[row.get('url')])
            filtered = filtered[:limit]
            if profile == 'bank_loan_ready':
                rank_purchases(filtered, {}, evidence_only=True)
            self._log_top_listings_summary(
                filtered, len(listings), min_score, days_old,
                excluded_districts, min_rooms, exclude_recently_sent, recently_sent_days,
            )
            return filtered
        except pymongo.errors.PyMongoError as e:
            logging.error(f"MongoDB error fetching top listings: {e}")
            raise

    def _log_top_listings_summary(self, filtered, total_count, min_score, days_old,
                                   excluded_districts, min_rooms,
                                   exclude_recently_sent, recently_sent_days) -> None:
        """Log summary of top-listing search results."""
        if days_old >= 365:
            logging.info(f"📊 Found {len(filtered)} top listings (score >= {min_score}, all time)")
        else:
            logging.info(f"📊 Found {len(filtered)} top listings (score >= {min_score}, last {days_old} days)")
        if excluded_districts:
            logging.info(f"🚫 Excluded districts: {excluded_districts}")
        if min_rooms > 0:
            logging.info(f"🛏️ Minimum rooms: {min_rooms}")
        if exclude_recently_sent:
            logging.info(f"🚫 Excluded recently sent listings (last {recently_sent_days} days)")
        logging.info(f"🚫 Omitted {total_count - len(filtered)} homes outside the report selection")

    @staticmethod
    def save_listings_to_mongodb(listings: list) -> int:
        """
        Save multiple listings to MongoDB
        Returns the number of successfully saved listings
        """
        try:
            handler = MongoDBHandler()
            saved_count = 0
            
            for listing in listings:
                # Convert Listing object to dict if needed
                if hasattr(listing, '__dict__'):
                    listing_dict = listing.__dict__
                else:
                    listing_dict = listing
                
                if handler.upsert_listing_with_history(listing_dict):
                    saved_count += 1
            
            handler.close()
            return saved_count
            
        except Exception as e:
            print(f"Error saving listings to MongoDB: {e}")
            return 0
    
    def increment_validation_failure(self, source: str):
        """Increment validation failure counter for a source."""
        try:
            self.metrics_collection.update_one(
                {"source": source},
                {"$inc": {"validation_failures": 1, "total_processed": 1}},
                upsert=True
            )
        except Exception as e:
            logger.warning(f"Failed to increment metrics: {e}")

    def get_validation_metrics(self, source: str = None) -> Dict:
        """Get validation metrics for a source or all sources."""
        query = {"source": source} if source else {}
        metrics = list(self.metrics_collection.find(query))
        result = {}
        for m in metrics:
            total = m.get("total_processed", 0)
            failures = m.get("validation_failures", 0)
            rate = (failures / total * 100) if total > 0 else 0
            result[m["source"]] = {"total": total, "failures": failures, "rate": rate}
        return result

    def reset_validation_metrics(self, source: str = None):
        """Reset metrics for a source or all sources."""
        query = {"source": source} if source else {}
        self.metrics_collection.delete_many(query)

    def create_outreach_jobs(self, jobs: List[Dict]) -> int:
        """Create pending outreach jobs in MongoDB for tracking and retry."""
        if not jobs:
            return 0
        from datetime import datetime, timezone
        job_docs = []
        for job in jobs:
            job_docs.append({
                'recipient_email': job['contact_email'],
                'listing_url': job['listing_url'],
                'listing_title': job.get('title', ''),
                'status': 'pending',
                'attempts': 0,
                'created_at': datetime.now(timezone.utc),
                'last_attempt': None,
                'next_retry': None,
                'error_message': None
            })
        result = self.outreach_collection.insert_many(job_docs)
        return len(result.inserted_ids)

    def get_pending_outreach_jobs(self, limit: int = 10) -> List[Dict]:
        """Get jobs ready for sending (pending or retry-eligible)."""
        from datetime import datetime, timezone
        now = datetime.now(timezone.utc)
        return list(self.outreach_collection.find({
            '$or': [
                {'status': 'pending'},
                {'status': 'retry', 'next_retry': {'$lte': now}}
            ]
        }).limit(limit))

    def mark_outreach_job_sent(self, job_id, sent_at: datetime = None) -> None:
        from datetime import datetime, timezone
        self.outreach_collection.update_one(
            {'_id': job_id},
            {'$set': {
                'status': 'sent',
                'sent_at': sent_at or datetime.now(timezone.utc)
            }}
        )

    def mark_outreach_job_failed(self, job_id, error: str, retry_at: datetime = None) -> None:
        from datetime import datetime, timezone
        self.outreach_collection.update_one(
            {'_id': job_id},
            {'$inc': {'attempts': 1},
             '$set': {
                 'last_attempt': datetime.now(timezone.utc),
                 'error_message': error,
                 'next_retry': retry_at,
                 'status': 'retry' if retry_at else 'failed'
             }}
        )
