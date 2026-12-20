import json
import os
import sys
import time
from datetime import datetime, timezone
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import Mock, patch
from uuid import uuid4

import pytest
from bs4 import BeautifulSoup
from pymongo import MongoClient

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from Application.helpers.utils import estimate_betriebskosten
from Application.scraping.immo_kurier_scraper import ImmoKurierScraper
from Application.scraping.purchase_identity import advert_id, property_groups
from Application.scraping.purchase_quality import distinct_purchases
from daily_prices import check_source, dibeo_price, misread_amount, price_fields
from Integration.mongodb_handler import MongoDBHandler, observation_filter, refreshed_listing

URL = 'https://www.willhaben.at/iad/immobilien/d/eigentumswohnung/wien/wien-1070-neubau/wohnung-123/'
DIBEO = 'https://www.dibeo.at/expose/123'
HOME = dict(source_enum='willhaben', url=URL, title='Ruhige Altbauwohnung mit Terrasse im siebten Bezirk',
            address='Wien, 07. Bezirk, Neubau', area_m2=76.25, rooms=3, bezirk='1070', price_total=390000,
            processed_at=1700000000, first_scraped_at=1690000000)


def test_publisher_identity_and_cross_site_matches_do_not_chain_across_units():
    ad = dict(HOME, _id=1, unit_number='5')
    peer = dict(ad, _id=2, source_enum='immo_kurier', url=DIBEO, unit_number=None, title=ad['title'].upper() + '!',
                address='1070 Wien', price_total=389000)
    alias = dict(peer, _id=3, url='https://www.dibeo.at/expose/agent/w-wohnung-kauf/wie/1070/bis400000/123/acvblr')
    key = 'immo_kurier:123'
    assert property_groups([ad, peer, alias]) == {1: key, 2: key, 3: key}
    third = dict(peer, _id=4, source_enum='findmyhome', url='https://www.findmyhome.at/5678123',
                 title=ad['title'] + ' - zu kaufen in 1070 Wien - Objektnr. 5678123')
    assert len(set(property_groups([ad, third]).values())) == 1
    assert property_groups([ad, dict(peer, unit_number='6')]) == {}
    assert property_groups([ad, dict(peer, title='Ruhige Wohnung')]) == {}
    assert property_groups([ad, dict(peer, rooms=2)]) == {}
    assert property_groups([ad, dict(peer, area_m2=76)]) == {}
    neighbour = dict(ad, _id=4, unit_number='6', url=URL.replace('123', '456'))
    assert property_groups([ad, peer, neighbour]) == {}
    archived = dict(neighbour, listing_status='taken')
    assert property_groups([ad, peer, archived]) == {1: key, 2: key}
    assert property_groups([dict(ad, listing_status='taken'), peer, archived]) == {}
    assert property_groups([ad, peer, dict(archived, unit_number='5')]) == {1: key, 2: key, 4: key}
    street = 'Neubaugasse 12, 1070 Wien'
    assert property_groups([dict(ad, address=street), peer, dict(archived, address=street, unit_number='5')]) == {
        1: key, 2: key, 4: key}
    assert property_groups([ad, dict(ad, _id=9, url=URL.replace('wohnung-', 'neu-'))]) == {
        1: 'willhaben:123', 9: 'willhaben:123'}
    assert len(list(distinct_purchases([dict(ad, property_id=key), dict(peer, property_id=key)]))) == 1
    assert advert_id('willhaben', 'https://fixture.invalid/wohnung-123') is None
    assert advert_id('immo_sn', 'https://immo.sn.at/immobilien/wohnung-HAABCD') == advert_id(
        'tips', 'https://immobilien.tips.at/immobilien/anderer-titel-HAABCD') == 'newspaper:HAABCD'


def test_dibeo_requires_a_label_and_the_same_offers_id_and_currency():
    def page(label, url='/expose/123'):
        offer = dict(price=450000, priceCurrency='EUR', url=url)
        return BeautifulSoup(f'<div class="attribute-value"><span>Kaufpreis</span><span>{label}</span></div>'
                             f'<script type="application/ld+json">{json.dumps({"offers": offer})}</script>'
                             '<div class="price">€ 300.000</div>', 'html.parser')
    assert dibeo_price(page('€ 450.000'), DIBEO) == (450000, False)
    assert dibeo_price(page('€ 450.000', '/expose/456'), DIBEO) is None
    assert dibeo_price(page('€ 440.000'), DIBEO) is None
    assert dibeo_price(page('auf Anfrage'), DIBEO) == (None, True)
    assert price_fields(HOME, (300, False), datetime.now(timezone.utc)) is None


def dibeo_page(headline='Preis auf Anfrage', price=0, cost='Nebenkosten', value='€ 559.000'):
    offer = dict(price=price, priceCurrency='EUR', url='/expose/123')
    data = [{'@type': 'Product', 'offers': offer},
            {'@type': 'PostalAddress', 'addressLocality': 'Wien', 'postalCode': '1070'}]
    return f"""<meta charset="utf-8"><h1>{HOME['title']}</h1>
        <script type="application/ld+json">{json.dumps(data)}</script>
        <h2>Neubaugasse 64</h2><h3 class="article-params stylized">
        <span class="param">45,58 m²</span><span class="param">3 Zimmer</span>
        <span class="param">{headline}</span></h3>
        <div class="attribute-title">Wohnfläche</div><div class="attribute-value">45,58 m<sup>2</sup></div>
        <div class="attribute-value"><span>{cost}</span><span>{value}</span></div>
        <div class="price">€ 300.000</div>"""


def test_discovery_and_daily_check_read_the_same_offer_instead_of_related_costs():
    scraper = object.__new__(ImmoKurierScraper)
    scraper.headers = {}
    scraper.session = Mock()
    for html, ask in [(dibeo_page(), (None, True)),
                      (dibeo_page('€ 232.432', 232432.43, 'Kaufpreis', '€ 232.432'), (232432.43, False))]:
        scraper.session.get.return_value = Mock(status_code=200, url=DIBEO, content=html.encode())
        listing = scraper.scrape_single_listing(DIBEO)
        assert (listing.price_total, listing.price_on_request) == ask
        assert listing.area_m2 == 45.58
        assert dibeo_price(BeautifulSoup(html, 'html.parser'), DIBEO) == ask
    for html in [dibeo_page(price=500000), dibeo_page(headline='€ 0'),
                 dibeo_page('€ 232.432', 232432.50, 'Kaufpreis', '€ 232.432')]:
        assert dibeo_price(BeautifulSoup(html, 'html.parser'), DIBEO) is None


def test_restoring_a_cross_unit_write_is_not_a_price_change():
    row = dict(HOME, price_per_m2=4500, price_history=[{'price_total': 395000, 'recorded_at': 1700000100}])
    assert 'price_history' not in price_fields(row, (395000, False), datetime.now(timezone.utc))
    row['price_per_m2'] = row['price_total'] / row['area_m2']
    assert len(price_fields(row, (395000, False), datetime.now(timezone.utc))['price_history']) == 2

    # A full scrape can misread a fee after an earlier successful check.
    page = BeautifulSoup(dibeo_page(), 'html.parser')
    row.update(price_total=559000, price_checked_at=1699999999, price_at_scrape=395000)
    assert misread_amount(page, row, (None, True))
    fields = price_fields(row, (None, True), datetime.now(timezone.utc), misread=True)
    assert 'price_history' not in fields and fields['price_at_scrape'] == 395000
    row['price_checked_at'] = 1700000001
    assert not misread_amount(page, row, (None, True))


def test_source_challenge_never_changes_prices_or_marks_them_checked():
    mongo = Mock()
    mongo.sale_snapshots.return_value = [dict(HOME, source_enum='immo_kurier', url=DIBEO)]
    with patch('daily_prices.time.sleep'), patch('daily_prices.requests.Session.get', return_value=Mock(status_code=429)):
        assert check_source(mongo, 'immo_kurier', apply=True)['blocked'] == 1
    mongo.correct_purchase_price.assert_not_called()
    mongo.confirm_prices.assert_not_called()


def response(url, **data):
    body = json.dumps({'props': {'pageProps': data}})
    return SimpleNamespace(status_code=200, url=url, content=f'<h1>Flat</h1><script id="__NEXT_DATA__">{body}</script>'.encode())


@pytest.mark.integration
def test_daily_check_verifies_slug_changes_records_once_and_keeps_each_source(monkeypatch):
    uri = os.getenv('MONGODB_URI', '')
    if not uri.startswith(('mongodb://localhost:', 'mongodb://127.0.0.1:')):
        pytest.skip('Requires local MongoDB')
    live = URL.replace('wohnung-123', 'neuer-titel-123')
    price = '375000'
    calls = []

    def fetch(self, url):
        calls.append(url)
        attrs = {'SEO_URL': live.split('/iad/')[1], 'PRICE': price, 'PRICE_FOR_DISPLAY': price,
                 'LOCATION/POSTCODE': '1070', 'ESTATE_SIZE/LIVING_AREA': '76,25', 'PROJECT/UNIT_PRICE_FROM': '250000'}
        ad = {'id': '123', 'adTypeId': 1, 'advertStatus': {'id': 'active'},
              'attributes': {'attribute': [{'name': k, 'values': [v]} for k, v in attrs.items()]}}
        if 'page=1' in url:
            return response(url, searchResult={'rowsFound': 1, 'rowsRequested': 200, 'pageRequested': 1,
                                               'advertSummaryList': {'advertSummary': [ad]}})
        assert url == live
        return response(url, advertDetails=ad)

    monkeypatch.setattr('daily_prices.WillhabenScraper._fetch_with_retry', fetch)
    with MongoClient(uri) as client:
        db = object.__new__(MongoDBHandler)
        homes = db.collection = client.immo_ci['prices_' + uuid4().hex]
        try:
            homes.insert_many([dict(HOME, sent_to_telegram=True), dict(HOME, source_enum='immo_kurier', url=DIBEO),
                               dict(HOME, listing_status='taken', url=URL.replace('123', '456'), rooms=2),
                               dict(HOME, is_genossenschaft=True, url=URL.replace('123', '321'))])
            old = db.get_listing(URL)
            assert check_source(db, 'willhaben')['changed'] == 1
            assert db.get_listing(URL) == old and calls[-1] == live
            assert check_source(db, 'willhaben', apply=True)['changed'] == 1
            after = db.get_listing(URL)
            assert after['price_total'] == 375000 and after['price_per_m2'] == 375000 / 76.25
            assert after['estimated_equity_eur'] > 0 and after['score'] == after['scores']['default']
            assert after['processed_at'] == old['processed_at'] and after['sent_to_telegram']
            assert after['price_at_scrape'] == 390000
            assert [item['price_total'] for item in after['price_history']] == [390000]
            assert not homes.replace_one(observation_filter(old), old).matched_count
            assert not db.correct_purchase_price(old, {'price_total': 345000})
            calls.clear()
            assert check_source(db, 'willhaben', apply=True)['unchanged'] == 1
            assert len(calls) == 1
            assert db.group_purchases(apply=True)['saved'] == 2
            assert db.group_purchases(apply=True)['updates'] == 0
            linked = db.get_listing(URL)
            assert db.get_listing(DIBEO)['property_id'] == linked['property_id']
            assert db.get_listing(DIBEO)['price_total'] == 390000
            fresh = refreshed_listing(linked, dict(HOME, price_total=375000, processed_at=time.time()))
            assert fresh['price_history'] == after['price_history'] and fresh['property_id'] == linked['property_id']
            price = 'Preis auf Anfrage'
            assert check_source(db, 'willhaben', apply=True)['changed'] == 1
            enquiry = db.get_listing(URL)
            assert enquiry['price_total'] is enquiry['price_per_m2'] is enquiry['estimated_equity_eur'] is None
            assert enquiry['price_on_request'] and len(enquiry['price_history']) == 2
            price = '360000'
            assert check_source(db, 'willhaben', apply=True)['changed'] == 1
            final = db.get_listing(URL)
            assert final['price_total'] == 360000 and not final['price_on_request']
            assert [item['price_total'] for item in final['price_history']] == [390000, 375000, None]
            assert homes.count_documents({}) == 4
        finally:
            homes.drop()

@pytest.mark.integration
def test_daily_corrections_preserve_verified_history_and_only_recheck_new_imports(monkeypatch):
    uri = os.getenv('MONGODB_URI', '')
    if not uri.startswith(('mongodb://localhost:', 'mongodb://127.0.0.1:')):
        pytest.skip('Requires local MongoDB')
    monkeypatch.setattr('daily_prices.time.sleep', lambda _: None)
    fetch = Mock(return_value=Mock(status_code=200, url=DIBEO, content=dibeo_page().encode()))
    monkeypatch.setattr('daily_prices.requests.Session.get', fetch)
    with MongoClient(uri) as client:
        db = object.__new__(MongoDBHandler)
        homes = db.collection = client.immo_ci['prices_' + uuid4().hex]
        try:
            row = dict(HOME, source_enum='immo_kurier', url=DIBEO, price_total=559000, price_at_scrape=559000,
                       area_m2=6445.58, processed_at=time.time() - 10, betriebskosten_estimated=True)
            other = dict(row, url=DIBEO + '/old', rooms=4, area_m2=77)
            homes.insert_many([row, other])
            homes.update_one({'url': other['url']}, {'$set': {'unit_number': '7', 'price_checked_at': time.time()}})
            assert check_source(db, 'immo_kurier', apply=True, recent=True)['unverified'] == 1
            assert db.get_listing(DIBEO) == row
            homes.replace_one({'url': other['url']}, other)
            stats = check_source(db, 'immo_kurier', apply=True, recent=True)
            assert stats['changed'] == stats['unverified'] == 1
            ad = db.get_listing(DIBEO)
            assert ad['price_on_request'] and ad['price_total'] is ad['price_at_scrape'] is None
            assert ad['area_m2'] == 45.58 and not ad.get('price_history')
            assert ad['betriebskosten_breakdown'] == estimate_betriebskosten(45.58)
            assert ad['betriebskosten'] == ad['betriebskosten_breakdown']['total_incl_vat']
            assert ad['processed_at'] == row['processed_at'] and db.get_listing(other['url']) == other
            homes.update_one({'url': other['url']}, {'$set': {'listing_status': 'taken'}})
            assert check_source(db, 'immo_kurier', apply=True, recent=True)['total'] == 0
            fetch.return_value.content = dibeo_page('€ 559.000', 559000, 'Kaufpreis', '€ 559.000').encode()
            assert check_source(db, 'immo_kurier', apply=True)['changed'] == 1
            priced = db.get_listing(DIBEO)
            homes.update_one({'url': DIBEO}, {'$set': {'price_per_m2': 123, 'estimated_equity_eur': 1}})
            assert check_source(db, 'immo_kurier', apply=True)['recalculated'] == 1
            fixed = db.get_listing(DIBEO)
            assert fixed['price_history'] == priced['price_history']
            assert fixed['price_per_m2'] == 559000 / 45.58
            assert fixed['estimated_equity_eur'] == priced['estimated_equity_eur'] > 1
            homes.update_one({'url': DIBEO}, {'$set': {'estimated_down_pct': 10, 'estimated_equity_eur': 55900,
                                                       'estimated_down_pct_kimv': 1}})
            assert check_source(db, 'immo_kurier', apply=True)['recalculated'] == 1
            assert db.get_listing(DIBEO)['estimated_down_pct_kimv'] == priced['estimated_down_pct_kimv']
            homes.update_one({'url': DIBEO}, {'$set': {'betriebskosten_breakdown': estimate_betriebskosten(6445.58)}})
            assert check_source(db, 'immo_kurier', apply=True)['recalculated'] == 1
            assert db.get_listing(DIBEO)['betriebskosten_breakdown'] == priced['betriebskosten_breakdown']
            assert check_source(db, 'immo_kurier', apply=True)['unchanged'] == 1
            fetch.return_value.content = dibeo_page().encode()
            assert check_source(db, 'immo_kurier', apply=True)['changed'] == 1
            assert [x['price_total'] for x in db.get_listing(DIBEO)['price_history']] == [None, 559000]
        finally:
            homes.drop()
