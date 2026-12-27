"""Houses for sale in Vienna. They stay out of the apartment listings, whose scores and prices ignore land."""
import logging

from Application.scraping.portal_scraper import PortalScraper
from Application.scraping.umland import read_ads, run

SEARCHES = {'findmyhome': 'https://www.findmyhome.at/immo/haus-kaufen/wien',
            'wohnnet': 'https://www.wohnnet.at/immobilien/haeuser-kaufen/wien/',
            'immo_sn': 'https://immo.sn.at/kaufen/haus/wien'}


def read_source(source):
    scraper = PortalScraper(source, None, {}, houses=True)
    with scraper.session:
        houses = [{'url': ad.url, 'source': source, 'title': ad.title, 'postcode': ad.bezirk,
                   'price_total': ad.price_total, 'area_m2': ad.area_m2, 'rooms': ad.rooms,
                   'image_url': ad.image_url, 'purchase_description': ad.purchase_description or ad.description,
                   'available_from': ad.available_from, 'processed_at': ad.processed_at} for ad in read_ads(scraper, SEARCHES[source])]
    return houses, scraper.source_available


def scan(_mongo):
    results = [read_source(source) for source in SEARCHES]
    return [house for houses, _ in results for house in houses], all(complete for _, complete in results)


if __name__ == '__main__':
    logging.basicConfig(level=logging.INFO, format='%(levelname)s %(message)s')
    run(scan, 'vienna_houses')
