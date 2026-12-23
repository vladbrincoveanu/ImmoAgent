"""Houses and flats for sale in the towns around Vienna, each with its closest railway station."""
import json
import logging
import re
import sys
from pathlib import Path

import requests

from Application.helpers.utils import smart_sleep
from Application.scraping.portal_scraper import PortalScraper
from Domain.location import Coordinates

SOURCE = 'immo_sn'  # Its sister papers print nearly the same ads.
SEARCHES = {'house': 'https://immo.sn.at/kaufen/haus/niederoesterreich',
            'apartment': 'https://immo.sn.at/kaufen/wohnung/niederoesterreich'}
MAX_PAGES = 60  # The search ends at the first page without new ads.
STEPHANSPLATZ = Coordinates(48.2085, 16.3731)
RADIUS_M = 40_000
STATIONS = [(Coordinates(lat, lon), name) for lat, lon, name in json.loads(
    (Path(__file__).resolve().parents[3] / 'dashboard/data/umland-stations.json').read_text())['stations']]


def umland_home(kind, ad):
    """The stored home, or None when the ad has no pin near Vienna."""
    pin = ad.coordinates
    if not pin or pin.distance_to(STEPHANSPLATZ) > RADIUS_M:
        return None
    metres, station = min((pin.distance_to(point), name) for point, name in STATIONS)
    street, _, town = ad.address.rpartition(f'{ad.bezirk} ')
    return {
        'url': ad.url, 'kind': kind, 'title': ad.title, 'postcode': ad.bezirk, 'town': town,
        'price_total': ad.price_total, 'area_m2': ad.area_m2, 'rooms': ad.rooms,
        'image_url': ad.image_url, 'processed_at': ad.processed_at,
        'station': station, 'station_m': round(metres),
        # Without a street the publisher only pins the town, often rounded to about a kilometre.
        'exact_pin': bool(re.search(r'\w', street)),
    }


def read_ads(scraper, search):
    """Yield every ad of one search. When this stops early, the scraper's source_available is False."""
    failures = 0
    for _, urls in scraper.listing_pages(search, MAX_PAGES):
        for url in urls:
            smart_sleep(1)
            try:
                ad = scraper.scrape_single_listing(url)
            except requests.RequestException as exc:
                logging.warning('%s ad failed (%s), skipping it', scraper.source, type(exc).__name__)
                failures += 1
                if failures < 2:
                    continue
                scraper.source_available = False  # Two in a row: the publisher is down, not one ad.
            else:
                failures = 0
            if not scraper.source_available:
                break
            if ad:
                yield ad


def scan(mongo):
    """Read every current ad again, so a stored home always had a working page and this price."""
    scraper = PortalScraper(SOURCE, mongo, {}, umland=True)
    homes, complete = [], True
    with scraper.session:
        for kind, search in SEARCHES.items():
            homes += filter(None, (umland_home(kind, ad) for ad in read_ads(scraper, search)))
            complete = complete and scraper.source_available
            if scraper.blocked:
                break
    return homes, complete


def run(scan, collection):
    from Integration.mongodb_handler import MongoDBHandler
    mongo = MongoDBHandler(maintain_indexes=False)
    if mongo.collection is None:
        sys.exit('Could not connect to MongoDB')
    homes, complete = scan(mongo)
    saved = mongo.save_homes(collection, homes)
    logging.info('%s: %d homes read, %d saved', collection, len(homes), saved)
    if not complete or not saved:
        sys.exit(f'The {collection} scan was incomplete')


if __name__ == '__main__':
    logging.basicConfig(level=logging.INFO, format='%(levelname)s %(message)s')
    run(scan, 'umland_homes')
