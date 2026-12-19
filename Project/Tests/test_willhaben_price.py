import json
import os
import sys
from types import SimpleNamespace
from unittest.mock import MagicMock, patch
from uuid import uuid4

import pytest
from bs4 import BeautifulSoup

sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "..")))

from Application.scraping.willhaben_scraper import WillhabenScraper  # noqa: E402


def ad_page(price_fields, price_box, project_teaser=''):
    """A willhaben detail page trimmed to the parts that carry prices."""
    attributes = [{'name': name, 'values': [value]} for name, value in price_fields.items()]
    data = {'props': {'pageProps': {'advertDetails': {
        'id': 1090643949, 'parentAdId': 1927267038, 'attributes': {'attribute': attributes}}}}}
    return BeautifulSoup(
        '<h1>GOLDENER PHÖNIX | LUXUS PENTHOUSE</h1>'
        f'<script id="__NEXT_DATA__" type="application/json">{json.dumps(data)}</script>'
        f'<div data-testid="contact-box-price-box"><span>{price_box}</span><span>Kaufpreis</span></div>'
        f'{project_teaser}', 'html.parser')


ON_REQUEST = {'ESTATE_PRICE/ONENQUIRY': 'Preis auf Anfrage', 'PRICE': 'Preis auf Anfrage',
              'PRICE_FOR_DISPLAY': 'Preis auf Anfrage', 'PROJECT/UNIT_PRICE_FROM': '391828'}
URL = ('https://www.willhaben.at/iad/immobilien/d/eigentumswohnung/wien/wien-1030-landstrasse/'
       'goldener-phoenix-luxus-penthouse-mit-dachterrasse-und-pool-blick-auf-donaukanal-1090643949/')


@pytest.mark.parametrize('fields, box, on_request', [
    (ON_REQUEST, 'Preis auf Anfrage', True),
    ({'ESTATE_PRICE/ONENQUIRY': 'Preis auf Anfrage'}, '', True),
    ({'PRICE': '0', 'PRICE_FOR_DISPLAY': 'Preis auf Anfrage'}, '', True),
    ({'PRICE': '0'}, 'Preis auf Anfrage', True),
    ({}, 'Preis auf Anfrage', True),
    ({}, '', False),
])
def test_only_explicit_enquiries_are_complete_when_the_ad_has_no_asking_price(fields, box, on_request):
    scraper = WillhabenScraper(config={'criteria': {}}, mongo=MagicMock())
    page = ad_page(fields, box, '<div data-testid="project-price">€ 391.828–4.873.000</div>')
    scraper._fetch_with_retry = lambda url: SimpleNamespace(status_code=200, url=url, content=str(page).encode())

    ad = scraper.scrape_single_listing(URL)

    assert ad.price_total is None
    assert ad.price_on_request is on_request


def test_price_on_request_unit_does_not_take_the_project_price_range():
    # Goldener Phönix penthouse (willhaben 1090643949): the unit has no price, its
    # parent-project teaser on the same page lists the range of all 35 units.
    page = ad_page(
        ON_REQUEST, 'Preis auf Anfrage',
        '<ul><li><div data-testid="attribute-title">Preis</div>'
        '<div data-testid="attribute-value">€ 391.828–4.873.000</div></li></ul>')

    assert object.__new__(WillhabenScraper).extract_price(page) is None


def test_legacy_price_boxes_cannot_supply_an_ambiguous_asking_price():
    page = BeautifulSoup('<div class="price-box">Kaufpreis € 391.828</div>'
                         '<div class="price-box">Kaufpreis € 4.873.000</div>', 'html.parser')
    assert object.__new__(WillhabenScraper).extract_price(page) is None


@pytest.mark.parametrize('fields', [{'PRICE': '360000'}, {'PRICE': '0', 'PRICE_FOR_DISPLAY': '€ 360.000'}, {'PRICE': '0'}])
def test_advertised_purchase_price_is_read(fields):
    page = ad_page(fields, '€ 360.000' if 'PRICE_FOR_DISPLAY' not in fields else '')

    assert object.__new__(WillhabenScraper).extract_price(page) == 360000


@pytest.mark.integration
def test_project_price_repair_only_corrects_verified_units_and_preserves_real_history():
    from pymongo import MongoClient
    from Integration.mongodb_handler import MongoDBHandler
    from repair_willhaben_prices import repair

    uri = os.getenv('MONGODB_URI', '')
    if not uri.startswith(('mongodb://localhost:', 'mongodb://127.0.0.1:')):
        pytest.skip('Requires local MongoDB')
    with MongoClient(uri) as client:
        mongo = object.__new__(MongoDBHandler)
        rows = mongo.collection = client.immo_ci['repair_' + uuid4().hex]
        original = dict(url=URL, parent_project_id=1927267038, source_enum='willhaben',
                        price_total=391828, price_per_m2=1600, price_at_scrape=391828, area_m2=244.79,
                        estimated_equity_eur=81500, processed_at=1700000000, sent_to_telegram=True,
                        price_history=[{'price_total': 391828}, {'price_total': 4100000}])
        other = dict(original, url=URL.replace('1090643949', '9999'))
        try:
            rows.insert_many([original, other])
            with patch('requests.Session.get') as fetch:
                fetch.return_value.url = URL
                fetch.return_value.status_code = 200
                fetch.return_value.text = str(ad_page({'PRICE': '4100000'}, '€ 4.100.000'))
                fetch.return_value.content = fetch.return_value.text.encode()
                assert repair(mongo, apply=True) == 0
                fetch.return_value.text = str(ad_page(ON_REQUEST, 'Preis auf Anfrage'))
                fetch.return_value.content = fetch.return_value.text.encode()
                assert repair(mongo) == 1
                assert rows.find_one({'url': URL}) == original
                assert repair(mongo, apply=True) == 1
                assert repair(mongo, apply=True) == 0
            fixed = rows.find_one({'url': URL})
            assert fixed['price_on_request'] and fixed['price_total'] is None
            assert fixed['price_per_m2'] is fixed['price_at_scrape'] is fixed['estimated_equity_eur'] is None
            assert fixed['price_history'] == [{'price_total': 4100000}]
            assert fixed['processed_at'] == 1700000000 and fixed['sent_to_telegram'] is True
            assert rows.find_one({'url': other['url']}) == other
        finally:
            rows.drop()
