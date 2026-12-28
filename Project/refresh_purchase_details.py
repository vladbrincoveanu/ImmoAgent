"""Re-read buyer disclosures on selected active purchase ads before publishing rankings."""
import os
import time
from collections import Counter
from datetime import datetime, timezone

import requests
from bson import ObjectId

from Application.scraping.immo_kurier_scraper import ImmoKurierScraper
from Application.scraping.portal_scraper import ListingRemoved, PortalScraper
from Application.scraping.willhaben_scraper import WillhabenScraper
from Integration.mongodb_handler import MAX_DETAIL_REFRESH, MongoDBHandler


def listing_ids(value):
    ids = list(dict.fromkeys(value.replace(',', ' ').split()))
    if not 1 <= len(ids) <= MAX_DETAIL_REFRESH or not all(ObjectId.is_valid(item) for item in ids):
        raise ValueError(f'Supply between 1 and {MAX_DETAIL_REFRESH} listing IDs')
    return [ObjectId(item) for item in ids]


def reader(source, mongo):
    config = {'criteria': {}, 'rotate_pages': True}
    if source == 'willhaben':
        return WillhabenScraper(config=config, mongo=mongo)
    if source == 'immo_kurier':
        return ImmoKurierScraper(config=config, mongo=mongo)
    return PortalScraper(source, mongo, {})


def refresh(mongo, ids, *, include_building=False):
    rows = mongo.selected_purchase_snapshots(ids, include_building=include_building)
    stats = Counter(requested=len(ids), selected=len(rows))
    scrapers = {}
    failures = 0
    for row in rows:
        source, url = row['source_enum'], row['url']
        if source not in scrapers:
            scrapers[source] = reader(source, mongo)
        scraper = scrapers[source]
        if not getattr(scraper, 'source_available', True) or getattr(scraper, 'blocked', False):
            continue
        time.sleep(1)
        stats['attempted'] += 1
        try:
            # Only explicitly selected sale ads can be withdrawn here. Never infer
            # availability for an expanded building or an alternate provider URL.
            if (source == 'findmyhome' and not include_building
                    and not row.get('builder_url') and not row.get('purchase_reserved')):
                ad = scraper.scrape_single_listing(url, report_removal=True)
            else:
                ad = scraper.scrape_single_listing(url)
        except ListingRemoved:
            stats['withdrawn'] += mongo.record_availability([(row, 'removed', datetime.now(timezone.utc))])
            continue
        except requests.RequestException:
            ad = None
        # Some readers return None for an unreachable detail page.
        if ad is None:
            failures += 1
            stats['unreadable'] += 1
            if include_building and failures >= 2:
                break
            continue
        failures = 0
        if mongo.refresh_purchase_details(row, ad):
            stats['updated'] += 1
            stats[source] += 1
    return stats


if __name__ == '__main__':
    selected = listing_ids(os.environ['LISTING_IDS'])
    mongo = MongoDBHandler(uri=os.environ['MONGODB_URI'], maintain_indexes=False)
    try:
        stats = refresh(mongo, selected, include_building=os.getenv('INCLUDE_BUILDING') == 'true')
        print('Purchase detail refresh:', dict(stats))
        if not (stats['updated'] or stats['withdrawn']):
            raise SystemExit('No matching purchase details or withdrawals confirmed')
    finally:
        mongo.close()
