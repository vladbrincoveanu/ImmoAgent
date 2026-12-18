"""
Cleanup module for immo-scouter.
Contains all database cleanup and maintenance functions.
"""

import time
import logging
import requests
from bs4 import BeautifulSoup
from datetime import datetime
from typing import Dict
from urllib.parse import urlsplit
from Integration.mongodb_handler import MongoDBHandler, is_valid_listing_data
from Integration.telegram_bot import TelegramBot
from Application.scraping.purchase_quality import removed_redirect

logger = logging.getLogger(__name__)

# Transfer availability is maintained separately. Keep the original ad and
# notification history even when it has no rent, a blank title or an old date.
PRUNABLE = {"coop_kind": {"$ne": "private_transfer"}}

DEFAULT_HEADERS = {
    'User-Agent': 'Mozilla/5.0 (compatible; ImmoScouter/1.0; +https://github.com/vladbrincoveanu/immo-scouter)'
}


def deep_cleanup_database(mongo_handler: MongoDBHandler) -> Dict[str, int]:
    """One-time comprehensive cleanup: removes invalid and very old listings and recalculates scores."""
    if mongo_handler is None or mongo_handler.collection is None:
        return {"checked": 0, "removed": 0, "invalid_data": 0, "broken_urls": 0, "old_removed": 0, "scores_calculated": 0}

    logging.info("🧹 Running DEEP CLEANUP (comprehensive database cleanup)...")

    stats = {
        "invalid_data": 0,
        "broken_urls": 0,
        "old_removed": 0,
        "scores_calculated": 0
    }

    invalid_query = {
        **PRUNABLE,
        "$or": [
            {"url": {"$exists": False}},
            {"url": None},
            {"url": ""},
        ]
    }
    invalid_result = mongo_handler.collection.delete_many(invalid_query)
    stats["invalid_data"] = invalid_result.deleted_count
    if stats["invalid_data"] > 0:
        logging.info(f"   ✅ Removed {stats['invalid_data']} listings with invalid data")

    # Only the URL revalidation pass can classify a source removal.
    # An unavailable portal must never erase the historical observation.
    stats["invalid_data"] += mongo_handler.invalidate_bad_prices()

    cutoff_ts = time.time() - (365 * 86400)
    old_result = mongo_handler.collection.delete_many({**PRUNABLE, "processed_at": {"$lt": cutoff_ts}})
    stats["old_removed"] = old_result.deleted_count
    if stats["old_removed"] > 0:
        logging.info(f"   ✅ Removed {stats['old_removed']} listings older than 365 days")

    missing_scores_query = {
        "$or": [
            {"score": {"$exists": False}},
            {"score": None}
        ]
    }
    listings_without_scores = list(mongo_handler.collection.find(missing_scores_query))

    if listings_without_scores:
        from Application.scoring import score_apartment_simple
        from collections import Counter
        source_counts = Counter(l.get('source', 'unknown') for l in listings_without_scores)
        logging.info(f"   🔍 Recalculating scores for {len(listings_without_scores)} listings without scores")
        logging.info(f"      By source: {dict(source_counts)}")

        success_count = 0
        for listing in listings_without_scores:
            try:
                score = score_apartment_simple(listing)
                mongo_handler.collection.update_one(
                    {"_id": listing["_id"]},
                    {"$set": {"score": score}}
                )
                success_count += 1
            except Exception as e:
                logging.debug(f"      ⚠️ Failed to calculate score: {e}")

        stats["scores_calculated"] = success_count
        if success_count > 0:
            logging.info(f"   ✅ Calculated {success_count} missing scores")

    total_removed = stats["invalid_data"] + stats["broken_urls"] + stats["old_removed"]
    logging.info(f"🧹 Deep cleanup complete: removed {total_removed} listings, calculated {stats['scores_calculated']} scores")

    return {
        "checked": len(listings_without_scores),
        "removed": total_removed,
        "invalid_data": stats["invalid_data"],
        "broken_urls": stats["broken_urls"],
        "old_removed": stats["old_removed"],
        "scores_calculated": stats["scores_calculated"]
    }


def comprehensive_cleanup_all_listings(mongo_handler: MongoDBHandler, max_age_days: int = 180, verify_urls: bool = True, batch_size: int = 100) -> Dict[str, int]:
    """
    Comprehensive cleanup that checks ALL listings for broken URLs and invalid data.
    This is more thorough than regular cleanup and should be run periodically.

    Args:
        mongo_handler: MongoDB handler instance
        max_age_days: Remove listings older than this (default: 180 days)
        verify_urls: Actually check if URLs are accessible (slower but thorough)
        batch_size: Process listings in batches to avoid memory issues

    Returns:
        Dictionary with cleanup statistics
    """
    if mongo_handler is None or mongo_handler.collection is None:
        return {"checked": 0, "removed": 0, "invalid_data": 0, "broken_urls": 0, "old_removed": 0}

    logging.info("🧹 Running COMPREHENSIVE cleanup (checking ALL listings for broken URLs)...")

    stats = {
        "checked": 0,
        "removed": 0,
        "invalid_data": 0,
        "broken_urls": 0,
        "old_removed": 0
    }

    invalid_query = {
        **PRUNABLE,
        "$or": [
            {"url": {"$exists": False}},
            {"url": None},
            {"url": ""},
        ]
    }
    invalid_result = mongo_handler.collection.delete_many(invalid_query)
    stats["invalid_data"] = invalid_result.deleted_count
    if stats["invalid_data"] > 0:
        logging.info(f"   ✅ Removed {stats['invalid_data']} listings with invalid data")

    # Only the URL revalidation pass can classify a source removal.
    # An unavailable portal must never erase the historical observation.
    stats["invalid_data"] += mongo_handler.invalidate_bad_prices()

    cutoff_ts = time.time() - (max_age_days * 86400)
    old_result = mongo_handler.collection.delete_many({**PRUNABLE, "processed_at": {"$lt": cutoff_ts}})
    stats["old_removed"] = old_result.deleted_count
    if stats["old_removed"] > 0:
        logging.info(f"   ✅ Removed {stats['old_removed']} listings older than {max_age_days} days")

    if verify_urls:
        all_listings = list(mongo_handler.collection.find(
            {
                **PRUNABLE,
                "$and": [
                    {"url": {"$exists": True}},
                    {"url": {"$ne": None}},
                    {"url": {"$ne": ""}}
                ]
            },
            {"url": 1, "_id": 1, "source": 1}
        ))

        total_listings = len(all_listings)
        if total_listings > 0:
            logging.info(f"   🔍 Checking {total_listings} listings for broken URLs...")

            broken_count = 0
            checked = 0

            for i in range(0, total_listings, batch_size):
                batch = all_listings[i:i + batch_size]
                for listing in batch:
                    url = listing.get("url")
                    if not url:
                        continue

                    checked += 1
                    url_invalid = False

                    try:
                        resp = requests.head(url, headers=DEFAULT_HEADERS, allow_redirects=True, timeout=8)
                        if resp.status_code == 404 or resp.status_code == 410:
                            url_invalid = True
                            logging.debug(f"💀 Broken URL (HTTP {resp.status_code}): {url}")
                        elif resp.status_code >= 400:
                            logging.debug(f"⚠️ URL returned {resp.status_code} (not deleting): {url}")
                    except requests.exceptions.RequestException as e:
                        logging.debug(f"⚠️ URL check failed (network error, not deleting): {url} — {e}")

                    if url_invalid:
                        try:
                            mongo_handler.collection.update_one(
                                {**PRUNABLE, "_id": listing["_id"]},
                                {"$set": {"url_is_valid": False, "invalidated_at": datetime.utcnow()}}
                            )
                            broken_count += 1
                        except Exception as exc:
                            logging.warning(f"⚠️ Failed to update listing {listing.get('_id')}: {exc}")

                if total_listings > batch_size:
                    progress = min(100, int((checked / total_listings) * 100))
                    logging.info(f"   🔍 Progress: {checked}/{total_listings} checked ({progress}%)...")

            stats["broken_urls"] = broken_count
            stats["checked"] = checked
            if broken_count > 0:
                logging.info(f"   ✅ Removed {broken_count} listings with broken URLs")
            else:
                logging.info(f"   ✅ All {checked} URLs are valid")

    stats["removed"] = stats["invalid_data"] + stats["broken_urls"] + stats["old_removed"]

    if stats["removed"] > 0:
        logging.info(f"🧹 Comprehensive cleanup complete: checked {stats['checked']} URLs, removed {stats['removed']} listings (invalid: {stats['invalid_data']}, broken URLs: {stats['broken_urls']}, old: {stats['old_removed']})")
    else:
        logging.info(f"🧹 Comprehensive cleanup complete: checked {stats['checked']} URLs, no listings removed")

    return stats


def clean_stale_or_broken_listings(mongo_handler: MongoDBHandler, max_age_days: int = 180, batch_limit: int = None, verify_urls: bool = True, aggressive: bool = False) -> Dict[str, int]:
    """Prune obviously broken/stale listings to avoid serving dead links.

    Args:
        mongo_handler: MongoDB handler instance
        max_age_days: Remove listings older than this (default: 180 days)
        batch_limit: Limit number of listings to check (None = check all)
        verify_urls: Actually check if URLs are accessible (slower but thorough)
        aggressive: If True, check ALL listings regardless of age, focusing on derstandard URLs
    """
    if mongo_handler is None or mongo_handler.collection is None:
        return {"checked": 0, "removed": 0, "invalid_data": 0, "broken_urls": 0}

    if aggressive:
        query = {"source": "derstandard"}
        logging.info("🧹 Running AGGRESSIVE cleanup on derstandard listings...")
    else:
        cutoff_ts = time.time() - (max_age_days * 86400)
        query = {"processed_at": {"$lt": cutoff_ts}}
        logging.info(f"🧹 Running cleanup on listings older than {max_age_days} days...")

    cursor = mongo_handler.collection.find({**PRUNABLE, **query}, {"url": 1, "price_total": 1, "area_m2": 1, "source": 1, "processed_at": 1})
    if batch_limit:
        cursor = cursor.limit(batch_limit)

    candidates = list(cursor)
    removed = 0
    invalid_data = 0
    broken_urls = 0

    for doc in candidates:
        doc_id = doc.get("_id")
        url = doc.get("url")
        price_total = doc.get("price_total")
        area_m2 = doc.get("area_m2")
        source = doc.get("source")

        if not doc_id:
            continue

        data_invalid = (not url) or (not isinstance(price_total, (int, float)) or price_total <= 0) or (not isinstance(area_m2, (int, float)) or area_m2 <= 0)

        url_invalid = False
        if verify_urls and url:
            try:
                resp = requests.head(url, headers=DEFAULT_HEADERS, allow_redirects=True, timeout=3)
                url_invalid = resp.status_code in (404, 410) or removed_redirect(resp.url)
                if url_invalid:
                    logging.debug(f"💀 Broken URL (HTTP {resp.status_code}): {url}")
            except Exception as e:
                logging.debug("URL temporarily unreachable (%s)", type(e).__name__)

        if url_invalid:
            if mongo_handler.mark_listing_taken(url, processed_at=doc.get('processed_at')):
                broken_urls += 1
            continue
        if data_invalid:
            try:
                result = mongo_handler.collection.delete_one({**PRUNABLE, "_id": doc_id, "processed_at": doc.get("processed_at")})
                removed += result.deleted_count
                invalid_data += result.deleted_count
            except Exception as exc:
                logging.warning(f"⚠️ Failed to delete listing {doc_id}: {exc}")

    if candidates:
        logging.info(f"🧹 Cleanup complete: checked {len(candidates)} listings, removed {removed} (invalid data: {invalid_data}, broken URLs: {broken_urls})")
    else:
        logging.info("🧹 No listings found matching cleanup criteria")

    return {"checked": len(candidates), "removed": removed, "invalid_data": invalid_data, "broken_urls": broken_urls}


def check_and_alert_rejection_rate(mongodb: MongoDBHandler, telegram_bot, threshold: float = 10.0):
    """Check rejection rate and send Telegram alert if above threshold."""
    metrics = mongodb.get_validation_metrics()
    for source, data in metrics.items():
        if data["rate"] > threshold:
            message = f"⚠️ High validation rejection rate for {source}: {data['rate']:.1f}% ({data['failures']}/{data['total']} failed)"
            if telegram_bot:
                telegram_bot.send_message(message)
            logging.warning(message)
    mongodb.reset_validation_metrics()


# Generic words like "verkauft" and the digits 404 also occur in valid ads,
# reference numbers and JavaScript. Only a removal notice is evidence.
SOFT_404_PATTERNS = (
    'anzeige wurde entfernt', 'inserat nicht mehr verfügbar', 'objekt nicht mehr verfügbar',
    'inserat ist nicht mehr aktiv', 'seite nicht gefunden', 'listing not found', 'page not found',
)

DEFAULT_HEADERS = {
    'User-Agent': 'Mozilla/5.0 (compatible; ImmoScouter/1.0; +https://github.com/vladbrincoveanu/immo-scouter)'
}

def mark_taken_listings(
    mongo_handler,
    source_filter: list = None,
    timeout: int = 5,
    rate_limit_delay: float = 0.0
) -> Dict[str, int]:
    """Lightweight post-scrape revalidation: check active listings for a source.

    Uses HEAD request first. For derstandard, if HEAD returns 200, does body scan.
    Marks 404/410 as taken. Skips already-taken listings.
    Returns dict with checked, newly_taken, already_taken counts.
    """
    stats = {"checked": 0, "newly_taken": 0, "already_taken": 0}

    listings = mongo_handler.active_listing_snapshots(source_filter)
    blocked_hosts = set()

    for idx, doc in enumerate(listings):
        url = doc.get('url')
        probe_url = doc.get('builder_url') or url
        source = doc.get('source_enum')
        if not url or not probe_url:
            continue

        try:
            host = urlsplit(probe_url).hostname
        except ValueError:
            continue
        if host in blocked_hosts:
            continue
        stats["checked"] += 1
        url_invalid = False

        try:
            resp = requests.head(probe_url, headers=DEFAULT_HEADERS, allow_redirects=True, timeout=timeout)
            if resp.status_code in (403, 429):
                blocked_hosts.add(host)
                logger.warning("Pausing revalidation of %s after HTTP %s", host, resp.status_code)
            elif resp.status_code in (404, 410) or removed_redirect(resp.url):
                url_invalid = True
            elif resp.status_code == 200 and source == 'derstandard':
                try:
                    get_resp = requests.get(url, headers=DEFAULT_HEADERS, allow_redirects=True, timeout=timeout, stream=True)
                    if get_resp.status_code in (403, 429):
                        blocked_hosts.add(host)
                        get_resp.close()
                        continue
                    chunk = b''
                    try:
                        for c in get_resp.iter_content(8192):
                            chunk += c
                            if len(chunk) > 51200:
                                break
                    finally:
                        get_resp.close()
                    body = BeautifulSoup(chunk.decode('utf-8', errors='ignore'), 'html.parser')
                    text = body.get_text(' ', strip=True).lower()
                    if get_resp.status_code == 200 and any(p in text for p in SOFT_404_PATTERNS):
                        url_invalid = True
                except Exception:
                    pass
        except requests.exceptions.RequestException:
            # Timeouts are not evidence of removal. Retry on the next pass.
            url_invalid = False

        if url_invalid:
            # A long sweep must not invalidate an observation made after its snapshot.
            was_updated = mongo_handler.mark_listing_taken(url, processed_at=doc.get('processed_at'))
            if was_updated:
                stats["newly_taken"] += 1
            else:
                stats["already_taken"] += 1

        if rate_limit_delay > 0 and idx < len(listings) - 1:
            time.sleep(rate_limit_delay)

    logging.info(f"🔍 mark_taken_listings: checked={stats['checked']}, newly_taken={stats['newly_taken']}, already_taken={stats['already_taken']}")
    return stats


def daily_revalidation(
    mongo_handler,
    timeout: int = 8
) -> Dict[str, int]:
    """Thorough daily revalidation of ALL active listings.

    Checks all active listings with rate limiting (0.5s between requests).
    Logs progress every 10%.
    Returns stats dict.
    """
    logging.info(f"🔍 daily_revalidation: starting...")
    stats = mark_taken_listings(mongo_handler, source_filter=None, timeout=timeout, rate_limit_delay=0.5)
    logging.info(f"✅ daily_revalidation complete: checked={stats['checked']}, newly_taken={stats['newly_taken']}")
    return stats
