"""Re-read buyer disclosures on selected active purchase ads before publishing rankings."""
import os
import time
from collections import Counter

import requests
from bson import ObjectId

from Application.scraping.immo_kurier_scraper import ImmoKurierScraper
from Application.scraping.portal_scraper import PortalScraper
from Application.scraping.purchase_identity import advert_id
from Application.scraping.purchase_quality import retry_detail_url
from Application.scraping.willhaben_scraper import WillhabenScraper
from Integration.mongodb_handler import MongoDBHandler


def listing_ids(value):
    ids = list(dict.fromkeys(value.replace(',', ' ').split()))
    if not 1 <= len(ids) <= 60 or not all(ObjectId.is_valid(item) for item in ids):
        raise ValueError('Supply between 1 and 60 listing IDs')
    return [ObjectId(item) for item in ids]


def reader(source, mongo):
    config = {'criteria': {}, 'rotate_pages': True}
    if source == 'willhaben':
        return WillhabenScraper(config=config, mongo=mongo)
    if source == 'immo_kurier':
        return ImmoKurierScraper(config=config, mongo=mongo)
    return PortalScraper(source, mongo, {})


def refresh(mongo, ids):
    stats = Counter(requested=len(ids))
    scrapers = {}
    for row in mongo.selected_purchase_snapshots(ids):
        source, url = row['source_enum'], row.get('url')
        if not isinstance(url, str) or not advert_id(source, url) or retry_detail_url(source, url) != url:
            continue
        if source not in scrapers:
            scrapers[source] = reader(source, mongo)
        scraper = scrapers[source]
        if not getattr(scraper, 'source_available', True) or getattr(scraper, 'blocked', False):
            continue
        time.sleep(1)
        stats['attempted'] += 1
        try:
            ad = scraper.scrape_single_listing(url)
        except requests.RequestException:
            continue
        if mongo.refresh_purchase_details(row, ad):
            stats['updated'] += 1
            stats[source] += 1
    return stats


if __name__ == '__main__':
    selected = listing_ids(os.environ['LISTING_IDS'])
    mongo = MongoDBHandler(uri=os.environ['MONGODB_URI'], maintain_indexes=False)
    try:
        stats = refresh(mongo, selected)
        print('Purchase detail refresh:', dict(stats))
        if not stats['updated']:
            raise SystemExit('No matching active purchase details confirmed')
    finally:
        mongo.close()
