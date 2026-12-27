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


def ad_page(price_fields, price_box, project_teaser='', *, ad_id=1090643949, project=1927267038):
    """A willhaben detail page trimmed to the parts that carry prices."""
    attributes = [{'name': name, 'values': [value]} for name, value in price_fields.items()]
    data = {'props': {'pageProps': {'advertDetails': {
        'id': ad_id, 'parentAdId': project, 'advertStatus': {'id': 'active'},
        'attributes': {'attribute': attributes}}}}}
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


@pytest.mark.parametrize('gross,expected', [('0', None), ('0,0', None), ('307,23', 307.23)])
def test_only_positive_monthly_totals_supersede_separate_running_costs(gross, expected):
    scraper = WillhabenScraper(config={'criteria': {}}, mongo=MagicMock())
    page = ad_page({'PRICE': '360000', 'ESTATE_PRICE/MONTHCOSTS_GROSS': gross}, '€ 360.000')
    scraper._fetch_with_retry = lambda url: SimpleNamespace(status_code=200, url=url, content=str(page).encode())
    assert scraper.scrape_single_listing(URL).monthly_charges_eur == expected


@pytest.mark.parametrize('fields,expected', [
    ({'DESCRIPTION': 'Besichtigung nach Vereinbarung'}, None),
    ({'DESCRIPTION': 'Ohne Balkon'}, False),
    ({'DESCRIPTION': 'Mit Terrasse'}, True),
    ({'GENERAL_TEXT_ADVERT/Ausstattung': '<p>Loggia</p>'}, True),
])
def test_purchase_balcony_ignores_a_neighbouring_unit(fields, expected):
    scraper = WillhabenScraper(config={'criteria': {}}, mongo=MagicMock())
    page = ad_page({'PRICE': '360000', **fields}, '€ 360.000',
                   '<aside>Andere Wohnung mit Balkon</aside>')
    scraper._fetch_with_retry = lambda url: SimpleNamespace(status_code=200, url=url, content=str(page).encode())
    assert scraper.scrape_single_listing(URL).balcony_terrace is expected


def test_purchase_living_area_keeps_the_publishers_measurement_for_price_checks():
    from dataclasses import asdict
    from Application.purchase_ranking import with_verified_living_area

    scraper = WillhabenScraper(config={'criteria': {}}, mongo=MagicMock())
    fields = {'PRICE': '550400', 'ESTATE_SIZE/LIVING_AREA': '69,23', 'ESTATE_SIZE/USEABLE_AREA': '66,04',
              'FREE_AREA/FREE_AREA_AREA': '6,37'}
    page = ad_page(fields, '€ 550.400', '<aside>Andere Wohnung: 32 m² Wohnfläche</aside>')
    scraper._fetch_with_retry = lambda url: SimpleNamespace(status_code=200, url=url, content=str(page).encode())
    ad = asdict(scraper.scrape_single_listing(URL))
    assert ad['area_m2'] == scraper.extract_area(page) == 69.23
    assert with_verified_living_area(ad)['area_m2'] == 66.04
    assert with_verified_living_area(dict(ad, area_m2=72))['area_m2'] == 72


def test_purchase_rate_uses_the_unit_area_even_when_the_plot_is_listed_first():
    # Willhaben 996891508 lists the 899 m² plot before the 714.71 m² usable space.
    fields = {'PRICE': '890000', 'PLOT/AREA': '899', 'ESTATE_SIZE/USEABLE_AREA': '714,71',
              'ESTATE_SIZE/LIVING_AREA': '0'}
    plot = '<div data-testid="attribute-value">899 m²</div>'
    scraper = object.__new__(WillhabenScraper)
    page = ad_page(fields, '€ 890.000', plot)
    assert round(scraper.extract_price(page) / scraper.extract_area(page), 2) == 1245.26

    fields['ESTATE_SIZE/LIVING_AREA'] = '242'
    assert scraper.extract_area(ad_page(fields, '€ 890.000', plot)) == 242
    living = '<li data-testid="attribute-item"><span>Wohnfläche</span><span>82,53 m²</span></li>'
    assert scraper.extract_area(ad_page({'PLOT/AREA': '899'}, '', plot + living)) == 82.53
    assert scraper.extract_area(ad_page({'PLOT/AREA': '899'}, '', plot)) is None


def search_page(page, urls):
    ads = [{'id': url.rstrip('/').split('-')[-1], 'adTypeId': 1, 'attributes': {'attribute': [
        {'name': 'SEO_URL', 'values': [url.split('/iad/')[-1]]},
        {'name': 'PRICE', 'values': ['396300' if page == 1 else 'Preis auf Anfrage']},
    ]}} for url in urls]
    result = {'pageRequested': page, 'rowsFound': 6, 'rowsRequested': 2,
              'advertSummaryList': {'advertSummary': ads}}
    data = {'props': {'pageProps': {'searchResult': result}}}
    return f'<script id="__NEXT_DATA__" type="application/json">{json.dumps(data)}</script>'


@pytest.mark.integration
def test_project_price_repair_only_corrects_verified_units_and_preserves_real_history(capsys):
    from pymongo import MongoClient
    from Integration.mongodb_handler import MongoDBHandler
    from repair_willhaben_prices import repair

    uri = os.getenv('MONGODB_URI', '')
    if not uri.startswith(('mongodb://localhost:', 'mongodb://127.0.0.1:')):
        pytest.skip('Requires local MongoDB')
    with MongoClient(uri) as client:
        mongo = object.__new__(MongoDBHandler)
        rows = mongo.collection = client.immo_ci['repair_' + uuid4().hex]
        original = dict(url=URL, parent_project_id=1927267038, source_enum='willhaben', bezirk='1030', bezirk_score=0,
                        price_total=391828, price_per_m2=1600, price_at_scrape=391828, area_m2=244.79,
                        estimated_equity_eur=81500, processed_at=1700000000, sent_to_telegram=True,
                        price_history=[{'price_total': 391828}, {'price_total': 4100000}])
        penthouse = dict(original, url=URL.replace('1090643949', '1729159597'), parent_project_id=1356802117,
                         area_m2=279.78, price_total=396300, price_at_scrape=396300, price_history=[])
        # Another home in this same project really does cost €396,300.
        priced = dict(penthouse, url=URL.replace('1090643949', '1618762807'), area_m2=41.72)
        # A regular refresh has already moved the guessed price into history.
        original.update(price_on_request=True, price_total=None)
        moved = penthouse['url'].replace('goldener-phoenix', 'neuer-titel')
        del penthouse['parent_project_id']
        changed = dict(priced, url=URL.replace('1090643949', '1229277273'), price_total=1360000,
                       price_at_scrape=1540000, parent_project_id=823863308,
                       price_history=[{'price_total': 1540000}, {'price_total': 1360000}])
        pages = {1: search_page(1, [priced['url']]), 2: search_page(2, [URL, changed['url']]),
                 3: search_page(3, [moved, priced['url']])}
        details = {
            URL: ad_page({'PRICE': 'Preis auf Anfrage'}, 'Preis auf Anfrage'),
            moved: ad_page({**ON_REQUEST, 'PROJECT/UNIT_PRICE_FROM': '396300'}, 'Preis auf Anfrage',
                           ad_id=1729159597, project=1356802117),
            changed['url']: ad_page({**ON_REQUEST, 'PROJECT/UNIT_PRICE_FROM': '1540000'}, 'Preis auf Anfrage',
                                    ad_id=1229277273, project=823863308),
            priced['url']: ad_page({'PRICE': '396300'}, '€ 396.300', ad_id=1618762807, project=1356802117),
        }

        def fetch(url, **kwargs):
            from urllib.parse import parse_qs, urlsplit
            query = parse_qs(urlsplit(url).query)
            body = pages[int(query['page'][0])] if query else str(details[url])
            return SimpleNamespace(status_code=200, url=url, content=body.encode(), text=body,
                                   raise_for_status=lambda: None)

        try:
            rows.insert_many([original, penthouse, priced, changed])
            with patch('requests.Session.get', side_effect=fetch):
                assert repair(mongo) == 3
                assert rows.find_one({'url': URL}) == original
                assert repair(mongo, apply=True) == 3
                assert repair(mongo, apply=True) == 0
            assert '1360000' in capsys.readouterr().out
            unverified = rows.find_one({'url': changed['url']})
            assert unverified['price_total'] is None and unverified['price_on_request']
            assert unverified['price_at_scrape'] == 1540000 and unverified['price_history'] == changed['price_history']
            for row in (original, penthouse):
                fixed = rows.find_one({'url': row['url']})
                assert fixed['price_on_request'] and fixed['price_total'] is None
                assert fixed['price_per_m2'] is fixed['price_at_scrape'] is fixed['estimated_equity_eur'] is None
                assert fixed['processed_at'] == 1700000000 and fixed['sent_to_telegram'] is True
                assert fixed['score'] == fixed['scores']['default']
                assert fixed['scores_version'] == 2 and fixed['bezirk_score'] > 0
                assert fixed['scores']['bank_loan_ready'] == 10.1  # 9.1 for district 3 plus 1 for floor area
            assert rows.find_one({'url': URL})['price_history'] == [{'price_total': 4100000}]
            assert rows.find_one({'url': priced['url']}) == priced
        finally:
            rows.drop()
