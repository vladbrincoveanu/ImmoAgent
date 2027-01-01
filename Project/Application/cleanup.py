"""
Cleanup module for Immo-Wien.
Contains all database cleanup and maintenance functions.
"""

import math
import os
import time
import logging
import requests
from bs4 import BeautifulSoup, SoupStrainer
from collections import defaultdict, Counter
from itertools import islice
from queue import Empty, SimpleQueue
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
import re
from urllib.parse import urlsplit, parse_qs
from typing import Dict
from Domain.brand import BROWSER_AGENT
from Integration.mongodb_handler import MongoDBHandler, is_valid_listing_data
from Application.scraping.purchase_identity import advert_id
from Application.scraping.purchase_quality import removed_redirect, timestamp_seconds, willhaben_advert_details
from Application.scraping.energy_certificate import PURCHASE_DETAIL
from Application.scraping.upfront_costs import upfront_costs
from Application.scraping.willhaben_rate import paced_session, WillhabenPaused

logger = logging.getLogger(__name__)

def _exclude_invalid(mongo: MongoDBHandler) -> int:
    # Age, bad data and temporary network failures are not withdrawal evidence.
    return mongo.hide_invalid({"url": {"$in": [None, ""]}}) + mongo.invalidate_bad_prices()


def deep_cleanup_database(mongo_handler: MongoDBHandler) -> Dict[str, int]:
    """Hide invalid records and calculate missing scores without pruning history."""
    stats = dict(checked=0, removed=0, invalid_data=0, broken_urls=0, old_removed=0, scores_calculated=0)
    if mongo_handler is None or mongo_handler.collection is None:
        return stats
    stats["invalid_data"] = _exclude_invalid(mongo_handler)
    missing_scores_query = {
        "listing_status": {"$ne": "taken"}, "url_is_valid": {"$ne": False},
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

    stats['checked'] = len(listings_without_scores)
    return stats


def comprehensive_cleanup_all_listings(mongo_handler: MongoDBHandler, max_age_days: int = 180,
                                       verify_urls: bool = True, batch_size: int = 100) -> Dict[str, int]:
    """Keep legacy arguments for callers. Listing history no longer has a TTL."""
    stats = dict(checked=0, removed=0, invalid_data=0, broken_urls=0, old_removed=0)
    if mongo_handler is None or mongo_handler.collection is None:
        return stats
    stats['invalid_data'] = _exclude_invalid(mongo_handler)
    if verify_urls:
        checks = mark_taken_listings(mongo_handler, timeout=8, rate_limit_delay=0.5)
        stats.update(checked=checks['checked'], broken_urls=checks['newly_taken'])
    return stats


def clean_stale_or_broken_listings(mongo_handler: MongoDBHandler, max_age_days: int = 180,
                                   batch_limit: int = None, verify_urls: bool = True,
                                   aggressive: bool = False) -> Dict[str, int]:
    """Check selected rows without deleting incomplete or stale observations."""
    stats = dict(checked=0, removed=0, invalid_data=0, broken_urls=0)
    if mongo_handler is None or mongo_handler.collection is None:
        return stats
    query = {"source": "derstandard"} if aggressive else {"processed_at": {"$lt": time.time() - max_age_days * 86400}}
    cursor = mongo_handler.collection.find({
        **query, "coop_kind": {"$ne": "private_transfer"}, "listing_status": {"$ne": "taken"},
        "url_is_valid": {"$ne": False},
    }, {key: 1 for key in ('url', 'processed_at', 'source_enum', 'price_total', 'price_on_request', 'area_m2', 'coop_source',
                            'buyable', 'is_genossenschaft', 'builder_url')})
    for doc in list(cursor.limit(batch_limit) if batch_limit else cursor):
        stats['checked'] += 1
        url = doc.get('url')
        if verify_urls and url and manual_probe(doc, mongo_handler, 3) in OFFLINE:
            stats['broken_urls'] += int(mongo_handler.mark_listing_taken(
                url, checked_at=datetime.now(timezone.utc), expected_processed_at=doc.get('processed_at')))
        elif not url or not is_valid_listing_data(doc, require_purchase_fields=not doc.get('is_genossenschaft'))[0]:
            stats['invalid_data'] += mongo_handler.hide_invalid({"_id": doc["_id"], "processed_at": doc.get("processed_at")})
    return stats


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
    'User-Agent': BROWSER_AGENT
}


OFFLINE = {'removed', 'sold'}


def manual_probe(row, mongo, timeout):
    with paced_session(mongo) as session:
        try:
            return probe_listing(row, session, timeout)
        except WillhabenPaused:
            return 'blocked'


def probe_listing(row, http, timeout, *, detail=False):
    """Only explicit publisher evidence can end an observation. A live URL alone cannot renew it."""
    url = row.get('builder_url') or row.get('url')
    if not isinstance(url, str):
        return 'unknown'
    wh = re.fullmatch(PURCHASE_DETAIL['willhaben'], url)
    body = detail and (wh or row.get('source_enum') == 'derstandard')
    opts = dict(headers=DEFAULT_HEADERS, allow_redirects=True, timeout=timeout)
    try:
        if not body:
            head = http.head(url, **opts)
            state = _response_state(url, head, wh)
            # A portal may support GET but explicitly reject the HEAD method.
            # Do not retry a block, a server outage or a broken redirect.
            if row.get('source_enum') != 'derstandard' or (state != 'reachable' and head.status_code not in (405, 501)):
                return state
        response = http.get(url, stream=True, **opts)
        try:
            state = _response_state(url, response, wh)
            if state != 'reachable':
                return state
            chunk = bytearray()
            for data in response.iter_content(16384):
                chunk.extend(data)
                if len(chunk) >= (2 * 1024 * 1024 if wh else 128 * 1024):
                    break
        finally:
            response.close()
        if wh:
            return willhaben_detail_state(bytes(chunk), wh)
        soup = BeautifulSoup(chunk.decode('utf-8', errors='ignore'), 'html.parser')
        text = soup.get_text(' ', strip=True).lower()
        return 'removed' if any(p in text for p in SOFT_404_PATTERNS) else 'reachable'
    except (requests.RequestException, ValueError, AttributeError):
        return 'unknown'


def provider_costs(row, http, timeout):
    """Read a co-op provider's page after the availability check. None leaves the saved costs alone."""
    url = row['builder_url']
    try:
        response = http.get(url, stream=True, headers=DEFAULT_HEADERS, allow_redirects=True, timeout=timeout)
        try:
            if _response_state(url, response, None) != 'reachable':
                return None
            chunk = bytearray()
            for data in response.iter_content(16384):
                chunk.extend(data)
                if len(chunk) >= 1024 * 1024:
                    break
        finally:
            response.close()
    except (requests.RequestException, ValueError, AttributeError):
        return None
    return upfront_costs(chunk.decode('utf-8', errors='ignore'), row.get('price_total'))


def willhaben_detail_state(content, wh):
    soup = BeautifulSoup(content, 'html.parser', parse_only=SoupStrainer('script', id='__NEXT_DATA__'))
    advert = willhaben_advert_details(soup)
    if str(advert.get('id')) != wh[1]:
        return 'unknown'
    status = (advert.get('advertStatus') or {}).get('id')
    if status in ('sold', 'reserved'):
        return status
    if status in ('expired', 'removed'):
        return 'removed'
    # A reservation can also carry a nonzero disposed flag. A missing
    # or inconsistent publisher status cannot establish a withdrawal.
    return 'active' if status == 'active' and not advert.get('disposed') else 'unknown'


def _response_state(url, response, wh):
    if response.status_code in (403, 429):
        return 'blocked'
    if response.status_code in (404, 410):
        return 'unknown' if isinstance(response.url, str) and response.url != url else 'removed'
    if response.status_code != 200:
        return 'unknown'
    if removed_redirect(response.url):
        return 'removed'
    if wh and isinstance(response.url, str):
        dest = urlsplit(response.url)
        expired = parse_qs(dest.query, keep_blank_values=True).get('fromExpiredAdId')
        if expired is not None:
            if (dest.scheme == 'https' and dest.hostname in ('www.willhaben.at', 'willhaben.at')
                    and dest.path.startswith('/iad/') and expired == [wh[1]]):
                return 'removed'
            return 'unknown'
    if isinstance(response.url, str):
        original, dest = urlsplit(url), urlsplit(response.url)
        if original.hostname != dest.hostname or original.path.rstrip('/') != dest.path.rstrip('/'):
            return 'unknown'
    return 'reachable'


def mark_taken_listings(mongo_handler, source_filter=None, timeout=5, rate_limit_delay=0.0):
    """Manual and post-scrape sweeps use the same evidence rules as scheduled checks."""
    stats = dict(checked=0, newly_taken=0, already_taken=0)
    blocked_hosts = set()
    for row in mongo_handler.active_listing_snapshots(source_filter):
        if not row.get('url'):
            continue
        try:
            host = urlsplit(row.get('builder_url') or row['url']).hostname
        except ValueError:
            continue
        if host in blocked_hosts:
            continue
        if stats['checked'] and rate_limit_delay:
            time.sleep(rate_limit_delay)
        stats['checked'] += 1
        state = manual_probe(row, mongo_handler, timeout)
        if state == 'blocked':
            blocked_hosts.add(host)
            logger.warning("Pausing revalidation of %s after an access block", host)
        elif state in OFFLINE:
            changed = mongo_handler.mark_listing_taken(
                row['url'], checked_at=datetime.now(timezone.utc), expected_processed_at=row.get('processed_at'))
            stats['newly_taken' if changed else 'already_taken'] += 1
    return stats


def daily_revalidation(mongo_handler, timeout=8):
    """Compatibility entry point for a manual full sweep."""
    return mark_taken_listings(mongo_handler, source_filter=None, timeout=timeout, rate_limit_delay=0.5)


def due_checks(rows, now):
    """Oldest attempts first per host. Reserve one in four slots for the historical backlog."""
    hosts = defaultdict(lambda: ([], []))
    for row in rows:
        url = row.get('builder_url') or row.get('url')
        if not row.get('url') or not isinstance(url, str):
            continue
        try:
            host = urlsplit(url).hostname
        except ValueError:
            continue
        if not host or row.get('source_enum') == 'derstandard' or ('.' + host.rstrip('.')).endswith('.derstandard.at'):
            continue
        checked = timestamp_seconds(row.get('availability_checked_at')) or 0
        observed = timestamp_seconds(row.get('processed_at')) or 0
        current = row.get('url_is_valid') is not False and (row.get('is_genossenschaft') or now - observed <= 7 * 86400)
        # Leave one hour of tolerance for shifts in each ad's position within
        # the 4-hour schedule. An exact cutoff could skip the entire next run.
        if now - checked >= (3 * 3600 if current else 23 * 3600):
            hosts[host.removeprefix('www.')][0 if current else 1].append((checked, row))
    for host, queues in hosts.items():
        current, backlog = (sorted(q, key=lambda x: x[0], reverse=True) for q in queues)
        ordered = []
        while current or backlog:
            fresh = bool(current) and (len(ordered) % 4 != 3 or not backlog)
            _, row = (current if fresh else backlog).pop()
            ordered.append((row, fresh))
        yield host, ordered


# The results pages might still say "active" for a reserved ad. With a run every 4 hours, each ad's own page
# is then read at least every two days.
OWN_PAGE_SECONDS = 44 * 3600


def own_page_read(row, *tried):
    """When a full scan or a detail check last read the ad's own page."""
    return max(timestamp_seconds(row.get(key)) or 0 for key in ('processed_at', 'page_checked_at', *tried))


def listed_as_active(scraper, due, deadline):
    """Yield the due Willhaben ads that each results page shows as active, with the time of that page.

    One page covers up to 200 ads, a detail check only one. A page can only confirm an ad.
    Ads that are missing, reserved or without a status keep their own detail check.
    """
    from repair_willhaben_prices import catalogue_page  # That module imports the scrapers.

    ads = defaultdict(list)
    for row in due:
        # Only the ad's own page can end a reservation.
        if not row.get('purchase_reserved') and (key := advert_id('willhaben', row['url'])):
            ads[key].append(row)
    page = last = 1
    # Stop once the pages left would cost more requests than the ads left.
    while page <= last and last - page < len(ads) and time.monotonic() < deadline:
        data = catalogue_page(scraper, page)
        checked = datetime.now(timezone.utc)
        last = math.ceil(data['rowsFound'] / data['rowsRequested'])
        results = data['advertSummaryList']['advertSummary']
        active = {f"willhaben:{ad['id']}" for ad in results
                  if (ad.get('advertStatus') or {}).get('id') == 'active' and not ad.get('disposed')}
        if not active:
            logger.warning('Willhaben results page %d shows no active ads. Using detail checks.', page)
            return
        yield [row for key in active & ads.keys() for row in ads.pop(key)], checked
        page += 1


def stale_reread_limit() -> int:
    """Older Willhaben ads to read again per sweep. Off by default, because each one can put a home back on the site."""
    value = os.getenv('STALE_REREADS_PER_RUN') or '0'
    try:
        return max(0, min(1200, int(value)))
    except ValueError:
        logger.warning('Invalid STALE_REREADS_PER_RUN, not reading older ads again')
        return 0


def scheduled_revalidation(mongo_handler, *, budget_seconds=195 * 60, delay=0.5):
    """Bound wall time, reuse connections and checkpoint per host even on partial runs."""
    deadline = time.monotonic() + budget_seconds
    pending = SimpleQueue()
    totals = {}
    for host, queue in due_checks(mongo_handler.active_listing_snapshots(), time.time()):
        totals[host] = Counter(due=len(queue))
        pending.put((host, queue, 0))

    def without_listed(queue, counts):
        """Save what the results pages confirm and return the ads that still need a detail check.

        Visible ads whose own page wasn't read for two days come last, oldest first. A failed try stays overdue,
        but goes behind the ads that nobody tried since, so a few broken pages can't hold up the others.
        """
        from Application.scraping.willhaben_scraper import WillhabenScraper

        confirmed = set()
        try:
            scraper = WillhabenScraper(config={'criteria': {}}, mongo=mongo_handler)  # Shares the request slots.
            for rows, checked in listed_as_active(scraper, [row for row, _ in queue], deadline):
                if rows:
                    counts['saved'] += mongo_handler.record_availability(
                        [(row, 'active', checked) for row in rows], listed=True)
                    for row in rows:
                        confirmed.add(row['url'])
                        row['availability_checked_at'] = checked  # A detail check in this run must match the saved row.
                    for name in ('checked', 'active', 'listed'):
                        counts[name] += len(rows)
        except WillhabenPaused:
            raise
        except (requests.RequestException, RuntimeError, ArithmeticError, ValueError, TypeError, KeyError, AttributeError) as exc:
            logger.warning('Willhaben results pages stopped early (%s). Using detail checks.', type(exc).__name__)
        overdue = sorted((item for item in queue if item[1] and item[0]['url'] in confirmed
                          and time.time() - own_page_read(item[0]) >= OWN_PAGE_SECONDS),
                         key=lambda x: own_page_read(x[0], 'page_tried_at'))
        counts['due'] += len(overdue)  # These get two checks in this run.
        counts['own_page_due'] = len(overdue)
        return [item for item in queue if item[0]['url'] not in confirmed] + overdue

    def sweep():
        with paced_session(mongo_handler) as session:
            while time.monotonic() < deadline:
                try:
                    host, rows, failures = pending.get_nowait()
                except Empty:
                    return
                counts = totals[host]
                if isinstance(rows, list):  # The first turn of this host.
                    if host == 'willhaben.at':
                        try:
                            rows = without_listed(rows, counts)
                        except WillhabenPaused as exc:
                            logger.warning("%s. Deferring %s and continuing with other hosts.", exc, host)
                            continue
                    rows = iter(rows)
                batch = []
                host_stopped = False
                # A host owns one slot for at most a checkpoint, then goes to the
                # back of the queue. Never run two requests for that host in parallel.
                for row, current in islice(rows, 50):
                    if time.monotonic() >= deadline:
                        host_stopped = True
                        break
                    try:
                        state = probe_listing(row, session, 8, detail=current)
                    except WillhabenPaused as exc:
                        logger.warning("%s. Deferring %s and continuing with other hosts.", exc, host)
                        host_stopped = True
                        break
                    batch.append((row, state, datetime.now(timezone.utc)))
                    # Only MyGEWO rows have a provider page. Portal rentals keep their own rate limits.
                    if state == 'reachable' and row.get('is_genossenschaft') and row.get('builder_url'):
                        if costs := provider_costs(row, session, 8):
                            counts['costs'] += mongo_handler.record_provider_costs(row, costs)
                    counts['checked'] += 1
                    counts[state] += 1
                    failures = failures + 1 if state == 'unknown' else 0
                    if state == 'blocked' or failures >= 10:
                        host_stopped = True
                        break
                    time.sleep(delay)
                if batch:
                    counts['saved'] += mongo_handler.record_availability(batch)
                if not host_stopped and counts['checked'] < counts['due']:
                    pending.put((host, rows, failures))
                elif not host_stopped and host == 'willhaben.at' and (limit := stale_reread_limit()):
                    # Use the time that's left to keep these homes visible.
                    from Application.main import refresh_stale_willhaben  # That module imports this one.
                    try:
                        counts.update(refresh_stale_willhaben(mongo_handler, deadline, limit=limit))
                    except Exception as exc:  # Optional work must not fail the availability run.
                        logger.warning('Reading stale Willhaben ads again failed (%s)', type(exc).__name__)

    with ThreadPoolExecutor(max_workers=4) as pool:
        workers = [pool.submit(sweep) for _ in range(min(4, len(totals)))]
        for worker in workers:
            worker.result()
    for host, counts in totals.items():
        print(f'{host}: {dict(counts)}', flush=True)
    return sum(totals.values(), Counter())
