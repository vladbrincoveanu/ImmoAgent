"""Homes around Vienna keep their own rules for area, station and pin precision."""
import sys
from pathlib import Path
from unittest.mock import MagicMock, patch

import pytest
import requests

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
sys.path.insert(0, str(Path(__file__).resolve().parent))

from Application.scraping import umland
from Application.scraping.portal_scraper import PortalScraper
from Integration.mongodb_handler import MongoDBHandler
from test_portal_scraper import AD, NEWS, response

URL = 'https://immo.sn.at' + AD
HOUSE = (NEWS.replace('Wohnung, Terrasse', 'Haus, Einfamilienhaus').replace('1210 Floridsdorf', '2500 Baden')
         .replace('"lat":48.27,"lon":16.4', '"lat":48.01,"lon":16.24'))


def read(html, *, near=True):
    scraper = PortalScraper('immo_sn', MagicMock(), {}, umland=near)
    with patch.object(scraper.session, 'get', return_value=response(URL, html)):
        return scraper.scrape_single_listing(URL)


def test_a_house_near_vienna_gets_its_closest_station():
    home = umland.umland_home('house', read(HOUSE))
    assert (home['postcode'], home['town'], home['price_total'], home['rooms']) == ('2500', 'Baden', 349500, 2.5)
    assert home['station'] == 'Baden' and 0 < home['station_m'] < 1000
    assert home['exact_pin'] is False
    photo = 'https://immo.sn.at/photo.jpg'
    with_photo = umland.umland_home('house', read(HOUSE + f'<meta property="og:image" content="{photo}">'))
    assert with_photo['image_url'] == photo and home['image_url'] is None
    street = umland.umland_home('house', read(HOUSE.replace('2500 Baden', 'Antonsgasse 19, 2500 Baden')))
    assert street['exact_pin'] is True and street['town'] == 'Baden'


def test_a_vienna_house_scan_takes_houses_but_no_flats_or_rental_buildings():
    house = HOUSE.replace('2500 Baden', '1210 Wien')
    pages = [house, house.replace('Einfamilienhaus', 'Kapitalanlage/Renditeobjekt'), NEWS]
    kept = []
    for html in pages:
        scraper = PortalScraper('immo_sn', MagicMock(), {}, houses=True)
        with patch.object(scraper.session, 'get', return_value=response(URL, html)):
            kept.append(scraper.scrape_single_listing(URL))
    assert kept[0].bezirk == '1210' and kept[1:] == [None, None]


def test_the_redirect_after_wohnnets_last_page_ends_the_search_normally():
    search = 'https://www.wohnnet.at/immobilien/haeuser-kaufen/wien/'
    end = response(search, '', 302)
    end.headers['Location'] = search
    scraper = PortalScraper('wohnnet', None, {}, houses=True)
    ad = '<a href="/immobilien/einfamilienhaus-1210-wien-kauf-5-zimmer-1"></a>'
    with patch.object(scraper.session, 'get', side_effect=[response(search, ad), end]), \
         patch('Application.scraping.portal_scraper.smart_sleep'):
        assert len(list(scraper.listing_pages(search, 60))) == 1
    assert scraper.source_available is True


def test_vienna_searches_still_reject_houses_and_other_towns():
    assert read(HOUSE, near=False) is None
    assert read(NEWS) is None  # A Vienna flat never enters the Umland list either.


@pytest.mark.parametrize('pin', ['"lat":48.41,"lon":15.6', None])
def test_a_home_far_away_or_without_a_pin_is_left_out(pin):
    html = HOUSE.replace('"lat":48.01,"lon":16.24', pin) if pin else HOUSE.replace('js-map-single', '')
    assert umland.umland_home('house', read(html)) is None


def test_a_blocked_publisher_makes_the_scan_incomplete_and_keeps_what_it_read():
    pages = [response(umland.SEARCHES['house'], f'<a href="{AD}"></a><a href="{AD}2"></a>'),
             response(URL, HOUSE), response(URL + '2', '', 429)]
    with patch('requests.Session.get', side_effect=pages), patch.object(umland, 'smart_sleep'), \
         patch('Application.scraping.purchase_scan.smart_sleep'):
        homes, complete = umland.scan(MagicMock())
    assert [home['url'] for home in homes] == [URL] and complete is False


def test_one_failed_ad_is_skipped_but_two_in_a_row_make_the_scan_incomplete():
    ads = ''.join(f'<a href="{AD}{n}"></a>' for n in ('', 2, 3))
    down = requests.ConnectionError()

    def scan(*house_ads):
        pages = [response(umland.SEARCHES['house'], ads), *house_ads]
        with patch('requests.Session.get', side_effect=pages) as get, patch.object(umland, 'smart_sleep'), \
             patch.object(umland, 'SEARCHES', {'house': umland.SEARCHES['house']}), \
             patch('Application.scraping.purchase_scan.smart_sleep'):
            return umland.scan(MagicMock()), get.call_count

    end = response(umland.SEARCHES['house'], ads)
    (homes, complete), _ = scan(down, response(URL + '2', HOUSE), down, end)
    assert len(homes) == 1 and complete is True
    (homes, complete), calls = scan(response(URL, HOUSE), down, down)
    assert len(homes) == 1 and complete is False and calls == 4


def test_saving_applies_the_shared_price_rules_and_leaves_vienna_listings_alone():
    handler = MongoDBHandler.__new__(MongoDBHandler)
    handler.client = None
    handler.db, handler.collection = MagicMock(), MagicMock()
    good = umland.umland_home('house', read(HOUSE))
    assert handler.save_homes('umland_homes', [good, {**good, 'url': URL + '2', 'price_total': 5000}]) == 1
    handler.db.__getitem__.assert_called_once_with('umland_homes')
    handler.collection.assert_not_called()
