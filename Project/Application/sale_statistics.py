"""One coverage and asking-price summary per overnight check, including its morning catch-up."""
import re
from collections import Counter, defaultdict
from datetime import timedelta
from statistics import median

from Application.scraping.purchase_identity import advert_id
from Application.scraping.purchase_quality import observation_seconds, timestamp_seconds
from Integration.mongodb_handler import is_valid_listing_data


def window_start(now):
    start = now.replace(hour=22, minute=17, second=0, microsecond=0)
    return start if start <= now else start - timedelta(days=1)


def needs_check(row, start):
    last = observation_seconds(row.get('price_checked_at')) or 0
    return last < max(start.timestamp(), timestamp_seconds(row.get('processed_at')) or 0)


def daily_statistics(rows, now):
    """Count work by URL, but sample each verified home just once for district medians."""
    start = window_start(now)
    sources = defaultdict(Counter)
    homes = set()
    representatives = {}
    verified = set()
    # Resolve ties by descending ID, as in the listing feed.
    for row in sorted(rows, key=lambda ad: str(ad['_id']), reverse=True):
        source = row['source_enum']
        counts = sources[source]
        # A morning relist moves the night's withdrawal from taken_at to relist_events.
        withdrawn = {timestamp_seconds(event.get('delisted_at')) for event in row.get('relist_events') or []}
        inactive = row.get('listing_status') == 'taken' or row.get('url_is_valid') is False
        if inactive:
            withdrawn.add(timestamp_seconds(row.get('taken_at')))
        for stamp in withdrawn:
            if stamp and start.timestamp() <= stamp <= now.timestamp():
                counts['withdrawn'] += 1
        if inactive:
            continue
        key = advert_id(source, row.get('url'))
        if not key:
            counts['unsupported'] += 1
            continue
        home = row.get('property_id') or key
        homes.add(home)
        counts['active'] += 1
        # Choose the representative before applying price filters. An older copy must
        # not supply an ask for a pending check or a price-on-request listing.
        rank = (-(observation_seconds(row.get('processed_at')) or 0), source,
                -(observation_seconds(row.get('price_checked_at')) or 0))
        if not row.get('purchase_reserved') and (home not in representatives or rank < representatives[home][0]):
            representatives[home] = (rank, row)
        if needs_check(row, start):
            counts['pending'] += 1
            continue
        counts['verified'] += 1
        verified.add(home)
        if row.get('price_on_request'):
            counts['on_request'] += 1

    districts = defaultdict(list)
    for _, row in representatives.values():
        district = str(row.get('bezirk'))
        if (needs_check(row, start) or row.get('price_on_request')
                or not re.fullmatch(r'1(?:0[1-9]|1[0-9]|2[0-3])0', district)
                or not is_valid_listing_data(row, require_purchase_fields=True)[0]):
            continue
        price = row['price_total']
        districts[district].append((price, price / row['area_m2']))
    return {
        '_id': start, 'as_of': now, 'properties': len(homes), 'verified_properties': len(verified),
        'sources': {source: dict(counts) for source, counts in sources.items()},
        'districts': {district: {'samples': len(values), 'median_eur': median(p for p, _ in values),
                                 'median_eur_m2': round(median(rate for _, rate in values), 2)}
                      for district, values in districts.items()},
    }
