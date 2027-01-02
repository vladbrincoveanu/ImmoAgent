import json
import os
import sys
import time
from collections import Counter
from contextlib import nullcontext
from datetime import datetime, timedelta, timezone
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import Mock, patch
from uuid import uuid4

import pytest
import requests
from bs4 import BeautifulSoup
from pymongo import MongoClient, monitoring
from pymongo.errors import NetworkTimeout
from requests import Timeout

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from Application.helpers.utils import estimate_betriebskosten
from Application.sale_statistics import daily_statistics
from Application.scraping.derstandard_scraper import DerStandardScraper
from Application.scraping.immo_kurier_scraper import ImmoKurierScraper
from Application.scraping.purchase_identity import advert_id, property_groups
from Application.scraping.purchase_quality import distinct_purchases
from daily_prices import SOURCES, check_source, dibeo_correction, dibeo_price, fetch, group, misread_amount, price_fields, report, run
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
    assert property_groups([dict(ad, address=street, title='Stiege 1 Top 5'),
                            dict(peer, address=street, title='Stiege 2 Top 5', unit_number='5')]) == {}
    assert property_groups([dict(ad, address=street), peer, dict(archived, address=street, unit_number='5')]) == {
        1: key, 2: key, 4: key}
    assert property_groups([ad, dict(ad, _id=9, url=URL.replace('wohnung-', 'neu-'))]) == {
        1: 'willhaben:123', 9: 'willhaben:123'}
    assert len(list(distinct_purchases([dict(ad, property_id=key), dict(peer, property_id=key)]))) == 1
    assert advert_id('willhaben', 'https://fixture.invalid/wohnung-123') is None
    assert advert_id('immo_sn', 'https://immo.sn.at/immobilien/wohnung-HAABCD') == advert_id(
        'tips', 'https://immobilien.tips.at/immobilien/anderer-titel-HAABCD') == 'newspaper:HAABCD'


def test_one_publisher_can_repeat_a_numbered_unit_but_not_merge_lookalike_flats():
    url = 'https://immobilien.derstandard.at/detail/'
    first = dict(HOME, _id=1, source_enum='derstandard', url=url + '15329238', title='Nußdorfer Straße 33 I Top 11 I 1090 Wien',
                 address='Nußdorfer Straße 33, 1090 Wien', bezirk='1090', area_m2=31.87, rooms=1, price_total=199000)
    second = dict(first, _id=2, url=url + '15351433', title='Nußdorfer Straße 33 I Top 11',
                  address='Nußdorfer Straße 33/11, 1090 Wien')
    key = 'derstandard:15329238'
    assert property_groups([first, second]) == {1: key, 2: key}
    withdrawn = dict(second, _id=3, url=url + '15310223', listing_status='taken')
    portal = dict(first, _id=4, source_enum='willhaben', url=URL, address='Wien, 09. Bezirk, Alsergrund')
    assert property_groups([first, second, withdrawn, portal]) == {1: key, 2: key, 3: key, 4: key}
    # Developers sell many flats of the same size and price in one building.
    for other in (dict(second, address='Nußdorfer Straße 33/12, 1090 Wien'), dict(second, price_total=205000),
                  dict(second, title='Helle Wohnung', address=first['address']), dict(second, floor='3', _id=3)):
        assert property_groups([dict(first, floor='1'), other]) == {}
    # Two headlines alone do not number a unit.
    assert property_groups([first, dict(second, address=first['address'])]) == {}
    stairs = [dict(second, address=f'Nußdorfer Straße 33/{stair}/11, 1090 Wien', _id=stair, url=f'{url}{stair}') for stair in (1, 2)]
    assert property_groups(stairs) == {}
    # A unit field without the staircase, or a staircase named by only one ad, is no match either.
    assert property_groups([dict(ad, unit_number='11') for ad in stairs]) == {}
    assert property_groups([dict(stairs[0], title='Stiege 1 Top 11'), dict(first, title='Stiege 2 Top 11')]) == {}
    # A syndicated copy can omit the unit from its address.
    title = 'Atemberaubende Aussicht über die Donau im Erstbezug'
    copy = dict(second, _id=4, source_enum='tips', title=title, address='Nußdorfer Straße 33, 1090 Wien',
                url='https://immobilien.tips.at/immobilien/aussicht-HAABCD')
    assert len(set(property_groups([dict(second, title=title), copy]).values())) == 1
    assert property_groups([dict(second, title=title), dict(copy, price_total=205000)]) == {}
    # Every repeated ad must agree with the copy, not just the first one.
    again = dict(second, _id=5, url=url + '15351434', floor='3')
    groups = property_groups([dict(second, title=title), again, dict(copy, floor='4')])
    assert groups == {2: 'derstandard:15351433', 5: 'derstandard:15351433'}
    assert property_groups([dict(second, title=title), dict(copy, address='Nußdorfer Straße 35, 1090 Wien')]) == {}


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
    data = [{'@type': 'Product', 'offers': offer, 'sku': '123', 'image': 'photo'},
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


def test_dibeo_room_conflict_can_only_confirm_the_same_unit_and_ask():
    html = dibeo_page('€ 390.000', 390000, 'Kaufpreis', '€ 390.000')
    soup = BeautifulSoup(html, 'html.parser')
    row = dict(HOME, url=DIBEO, source_enum='immo_kurier', rooms=2, area_m2=45.58, image_url='photo')
    ask = dibeo_price(soup, DIBEO)
    assert dibeo_correction(soup, row, ask) == {'area': 45.58, 'misread': False}
    for different in (dict(price_total=410000), dict(image_url='other'), dict(title='Other unit'),
                      dict(area_m2=45), dict(url=DIBEO + '4')):
        assert dibeo_correction(soup, {**row, **different}, ask) is None


def test_dibeo_rechecks_area_precision_and_permanent_redirects_against_current_unit(monkeypatch):
    alias = 'https://www.dibeo.at/expose/agent/w-wohnung-kauf/wie/1070/bis400000/123/acvblr'
    canonical = dict(HOME, url=DIBEO, source_enum='immo_kurier', area_m2=45.58, image_url='photo',
                     price_checked_at=datetime.now(timezone.utc))
    legacy = dict(canonical, url=alias, price_total=420000, price_checked_at=None, rooms=4, area_m2=65)
    html = (f'<link rel="canonical" href="{DIBEO}">' + dibeo_page('€ 390.000', 390000, 'Kaufpreis', '€ 390.000')
            .replace('m<sup>2</sup>', 'm<sup>2</sup> (3 Zimmer)'))
    page = Mock(status_code=200, url=DIBEO, content=html.encode())
    redirect = Mock(status_code=301, url=alias, headers={'Location': DIBEO})
    mongo = Mock()
    mongo.correct_purchase_price.return_value = True
    fetch = Mock()
    monkeypatch.setattr('daily_prices.fetch', fetch)

    def check(row, *others, target=redirect, again=page):
        mongo.sale_snapshots.return_value = [row, *others]
        mongo.get_listing.return_value = row
        pages = iter([page, again])
        fetch.side_effect = lambda _, url: next(pages) if url == DIBEO else target
        return check_source(mongo, 'immo_kurier', apply=True, recent=True)

    rounded = dict(canonical, price_checked_at=None, rooms=2, area_m2=46)
    assert check(dict(rounded, image_url='other'))['unverified'] == 1
    assert check(legacy)['unverified'] == 1
    assert check(legacy, dict(canonical, price_total=395000))['unverified'] == 1
    assert check(legacy, dict(canonical, image_url='other'))['unverified'] == 1
    assert check(legacy, canonical, target=Mock(status_code=302, headers={'Location': DIBEO}))['unverified'] == 1
    assert check(legacy, canonical, target=Mock(status_code=301, headers={'Location': DIBEO + '4'}))['unverified'] == 1
    assert check(dict(legacy, image_url='other'), canonical)['unverified'] == 1
    unrelated = dict(legacy, price_total=390000, image_url='other', title='Another unit')
    assert check(unrelated, canonical)['unverified'] == 1
    assert check(legacy, canonical, again=Mock(status_code=200, url=DIBEO,
                                             content=html.replace('3 Zimmer)', '4 Zimmer)').encode()))['unverified'] == 1
    with patch('daily_prices.stale_calculations', return_value=False):
        mongo.confirm_prices.return_value = 1
        assert check(dict(unrelated, rooms=3), canonical)['unchanged'] == 1
    mongo.correct_purchase_price.assert_not_called()
    assert check(rounded)['recalculated'] == 1
    fields = mongo.correct_purchase_price.call_args.args[1]
    assert fields['area_m2'] == 45.58 and 'rooms' not in fields and 'price_history' not in fields
    assert check(legacy, canonical)['changed'] == 1
    fields = mongo.correct_purchase_price.call_args.args[1]
    assert fields['area_m2'] == 45.58 and fields['rooms'] == 3 and fields['price_total'] == 390000
    assert fields['price_at_scrape'] == fields['price_history'][0]['price_total'] == 420000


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
    with patch('daily_prices.time.sleep'), patch('daily_prices.requests.Session.get', return_value=Mock(status_code=429)) as fetch:
        assert check_source(mongo, 'immo_kurier', apply=True)['blocked'] == 1
        with pytest.raises(SystemExit, match='immo_kurier'):
            run(mongo, ['immo_kurier'], True)
        assert fetch.call_count == 2  # Each run stops after the first challenge.
    mongo.record_availability.assert_not_called()
    mongo.correct_purchase_price.assert_not_called()
    mongo.confirm_prices.assert_not_called()


def test_an_unreachable_publisher_is_stopped_after_ten_failures_in_a_row():
    mongo = Mock()
    mongo.sale_snapshots.return_value = [
        dict(HOME, source_enum='immo_kurier', url=DIBEO + str(n)) for n in range(40)]
    down = requests.ConnectTimeout()
    with patch('daily_prices.time.sleep'), patch('daily_prices.requests.Session.get', side_effect=down) as get:
        assert check_source(mongo, 'immo_kurier', apply=True)['blocked'] == 1
        assert get.call_count == 10
    mongo.record_availability.assert_not_called()
    mongo.confirm_prices.assert_not_called()
    # One answer proves the publisher is up, so scattered failures never stop the run.
    session = requests.Session()
    with patch('daily_prices.time.sleep'), patch.object(
            session, 'get', side_effect=([down] * 9 + [Mock(status_code=404)]) * 2):
        for n in range(20):
            with pytest.raises(requests.ConnectTimeout) if n % 10 < 9 else nullcontext():
                fetch(session, DIBEO)


def test_price_run_rechecks_every_publisher_after_concurrent_imports():
    assert 'derstandard' not in SOURCES
    with patch('daily_prices.check_source', return_value=Counter(total=1, unchanged=1)) as check:
        run(Mock(), SOURCES, True)
        assert len({call.kwargs['deadline'] for call in check.call_args_list}) == 1
        assert sorted((c.args[1], c.kwargs['recent']) for c in check.call_args_list) == sorted(
            (s, retry) for s in SOURCES for retry in (False, True))
        check.reset_mock()
        run(Mock(), SOURCES, False)
        assert check.call_count == len(SOURCES)


def test_scheduled_summary_records_unresolved_urls_even_when_their_home_was_checked():
    mongo = Mock()
    now = datetime.now(timezone.utc)
    live = dict(HOME, _id=1, price_checked_at=now, property_id='shared')
    pending = dict(HOME, _id=2, source_enum='immo_kurier', url=DIBEO, property_id='shared')
    search = dict(HOME, _id=3, url='https://www.willhaben.at/iad/')
    retired = dict(HOME, _id=4, source_enum='derstandard', url='https://immobilien.derstandard.at/detail/15329238')
    mongo.sale_snapshots.return_value = [live, pending, search, retired]
    with pytest.raises(SystemExit, match='immo_kurier'):
        report(mongo, apply=True)
    saved = mongo.save_price_day.call_args.args[0]
    assert 'derstandard' not in saved['sources']
    assert saved['verified_properties'] == saved['properties'] == 1
    assert saved['sources']['immo_kurier']['pending'] == 1
    pending['price_checked_at'] = now
    report(mongo, apply=True)
    report(mongo, apply=False)
    assert mongo.save_price_day.call_count == 2


def test_scheduled_linking_retries_only_conflicts_and_reports_persistent_races():
    mongo = Mock()
    conflict = {'updates': 2, 'saved': 1}
    mongo.group_purchases.side_effect = [conflict, {'updates': 1, 'saved': 1}, conflict, conflict]
    group(mongo, apply=True)
    with pytest.raises(SystemExit, match='conflicted'):
        group(mongo, apply=True)


@pytest.mark.integration
def test_price_run_rereads_conflicted_rows_and_rechecks_only_missing_prices(monkeypatch):
    import daily_prices

    uri = os.getenv('MONGODB_URI', '')
    if not uri.startswith(('mongodb://localhost:', 'mongodb://127.0.0.1:')):
        pytest.skip('Requires local MongoDB')
    with MongoClient(uri) as client:
        db = object.__new__(MongoDBHandler)
        db.db = client['daily_prices_' + uuid4().hex]
        homes = db.collection = db.db.listings
        try:
            second = URL.replace('123', '456')
            third = URL.replace('123', '789')
            homes.insert_many([dict(HOME, url=url, price_per_m2=390000 / 76.25) for url in (URL, second)])
            original = db.confirm_prices
            calls = []

            def confirm(batch):
                calls.append({r['url'] for r, _ in batch})
                if len(calls) == 1:
                    homes.update_one({'url': second}, {'$set': {'processed_at': time.time(), 'price_total': 410000}})
                    homes.insert_one(dict(HOME, url=third, price_per_m2=390000 / 76.25))
                return original(batch)

            def catalogue(scraper, deadline):
                return {advert_id('willhaben', url): (url, (390000, False), datetime.now(timezone.utc), [url + 'a.jpg', url + 'b.jpg'])
                        for url in (URL, second, third)}

            monkeypatch.setattr(db, 'confirm_prices', confirm)
            monkeypatch.setattr(daily_prices, 'catalogue', catalogue)
            monkeypatch.setattr(daily_prices, 'willhaben_price', lambda *_: (390000, False))
            monkeypatch.setattr(daily_prices, 'stale_calculations', lambda _: False)
            run(db, ['willhaben'], True)
            assert calls == [{URL, second}, {third}]
            assert db.db.listing_photos.find_one({'_id': second}) == {
                '_id': second, 'photos': [second + 'a.jpg', second + 'b.jpg']}
            assert 'image_urls' not in db.get_listing(second)
            assert [x['price_total'] for x in db.get_listing(second)['price_history']] == [410000]
            report(db, apply=True)
            run(db, ['willhaben'], True, recent=True)
            report(db, apply=True)
            assert db.db.sale_price_days.count_documents({}) == 1
            assert db.db.sale_price_days.find_one()['sources']['willhaben']['verified'] == 3
            assert len(db.get_listing(second)['price_history']) == 1
            assert len(calls) == 2
        finally:
            client.drop_database(db.db.name)


def test_missing_dibeo_shortcut_checks_the_stored_url_before_closing():
    url = 'https://www.dibeo.at/expose/agent/w-wohnung-kauf/wie/1070/bis400000/123/acvblr'
    mongo = Mock()
    mongo.sale_snapshots.return_value = [dict(HOME, url=url, source_enum='immo_kurier', area_m2=45.58)]
    mongo.record_availability.return_value = 1
    mongo.confirm_prices.return_value = 1
    short = Mock(status_code=404, url=DIBEO)
    page = dibeo_page('€ 390.000', 390000, 'Kaufpreis', '€ 390.000')
    with patch('daily_prices.fetch', side_effect=[short, Mock(status_code=200, url=url, content=page.encode())]), \
            patch('daily_prices.stale_calculations', return_value=False):
        assert check_source(mongo, 'immo_kurier', apply=True)['unchanged'] == 1
        mongo.record_availability.assert_not_called()
    with patch('daily_prices.fetch', side_effect=[short, Mock(status_code=410, url=url)]) as fetch:
        assert check_source(mongo, 'immo_kurier', apply=True)['removed'] == 1
        assert fetch.call_args.args[1] == url


def response(url, **data):
    body = json.dumps({'props': {'pageProps': data}})
    return SimpleNamespace(status_code=200, url=url, content=f'<h1>Flat</h1><script id="__NEXT_DATA__">{body}</script>'.encode())


@pytest.mark.parametrize('final_url', [URL, URL.replace('wohnung-123', 'neu-123')])
def test_willhaben_sold_is_terminal_only_on_the_right_ad(monkeypatch, final_url):
    mongo = Mock()
    mongo.sale_snapshots.return_value = [HOME]
    mongo.record_availability.return_value = 1
    monkeypatch.setattr('daily_prices.catalogue', lambda scraper, deadline: {})
    status = {'id': '456', 'advertStatus': {'id': 'sold'}}
    monkeypatch.setattr('daily_prices.WillhabenScraper._fetch_with_retry',
                        lambda self, url: response(final_url, advertDetails=status))
    assert check_source(mongo, 'willhaben', apply=True)['unverified'] == 1
    mongo.record_availability.assert_not_called()
    status['id'] = '123'
    assert check_source(mongo, 'willhaben', apply=True)['removed'] == 1
    assert mongo.record_availability.call_args.args[0][0][1] == 'sold'


def test_willhaben_catch_up_does_not_start_another_catalogue_page_after_the_deadline():
    mongo = Mock()
    mongo.sale_snapshots.return_value = [HOME]
    page = dict(rowsFound=400, rowsRequested=200, advertSummaryList={'advertSummary': []})
    with patch('daily_prices.catalogue_page', return_value=page) as load, \
            patch('daily_prices.time.monotonic', side_effect=[1, 1, 2, 2, 2]):
        assert check_source(mongo, 'willhaben', recent=True, deadline=2)['timeout'] == 1
    load.assert_called_once()
    mongo.confirm_prices.assert_not_called()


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
            monkeypatch.setattr('daily_prices.catalogue', lambda scraper, deadline: {})
            redirect = Mock(status_code=200, url='https://www.willhaben.at/iad/?fromExpiredAdId=456', content=b'')
            monkeypatch.setattr('daily_prices.WillhabenScraper._fetch_with_retry', lambda self, url: redirect)
            assert check_source(db, 'willhaben', apply=True)['unverified'] == 1
            assert db.get_listing(URL) == final
            old_slug = URL.replace('wohnung-', 'alt-')
            homes.insert_one(dict(HOME, url=old_slug))
            redirect.status_code, redirect.url = 404, old_slug
            assert check_source(db, 'willhaben', apply=True, recent=True)['removed'] == 1
            assert db.get_listing(old_slug)['listing_status'] == 'taken' and db.get_listing(URL) == final
            redirect.status_code, redirect.url = 200, 'https://www.willhaben.at/iad/?fromExpiredAdId=123'
            assert db.record_availability([(old, 'removed', datetime.now(timezone.utc))]) == 0
            homes.insert_one(dict(HOME, url=live))
            assert check_source(db, 'willhaben', apply=True, recent=True)['removed'] == 2
            assert db.get_listing(live)['offline_reason'] == 'removed'
            gone = db.get_listing(URL)
            assert gone['price_history'] == final['price_history'] and gone['offline_reason'] == 'removed'
            assert check_source(db, 'willhaben', apply=True)['total'] == 0
            returned = refreshed_listing(gone, dict(HOME, processed_at=time.time()), reactivate=True)
            assert returned['relist_events'][0]['price_at_removal'] == 360000
            assert returned['relist_events'][0]['delisted_at'] == gone['taken_at']
            homes.replace_one({'url': URL}, returned)
            stats = daily_statistics(db.sale_snapshots(), datetime.now(timezone.utc))
            assert stats['sources']['willhaben']['withdrawn'] == 3
            assert homes.count_documents({}) == 6
        finally:
            homes.drop()

@pytest.mark.integration
def test_daily_corrections_keep_history_and_catch_up_on_missed_ads(monkeypatch):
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
            # A missed overnight check on an older ad still belongs in the morning catch-up.
            homes.update_one({'url': DIBEO}, {'$set': {'processed_at': time.time() - 3 * 86400,
                                                       'price_checked_at': time.time() - 2 * 86400}})
            assert check_source(db, 'immo_kurier', apply=True, recent=True)['unchanged'] == 1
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

            # A matching ad can disclose a price without publishing a usable area.
            homes.update_one({'url': DIBEO}, {'$set': {'area_m2': None, 'image_url': 'photo'}})
            html = dibeo_page('€ 432.000', 432000, 'Kaufpreis', '€ 432.000')
            fetch.return_value.content = html.replace('45,58 m²', '').replace('45,58 m<sup>2</sup>', 'keine Angabe').encode()
            assert check_source(db, 'immo_kurier', apply=True)['changed'] == 1
            priced = db.get_listing(DIBEO)
            assert priced['price_total'] == 432000 and priced['price_per_m2'] is None
            assert [x['price_total'] for x in priced['price_history']] == [None, 559000, None]
        finally:
            homes.drop()


def test_daily_statistics_count_all_ads_but_sample_each_confirmed_home_once():
    start = datetime(2026, 1, 2, 22, 17, tzinfo=timezone.utc)
    ad = dict(HOME, _id=1, price_checked_at=start, property_id='shared')
    copy = dict(ad, _id=2, source_enum='immo_kurier', url=DIBEO, price_total=400000,
                processed_at=start.timestamp())
    gone = dict(ad, _id=3, listing_status='taken', taken_at=start)
    pending = dict(HOME, _id=4, url=URL.replace('123', '456'))
    rows = [ad, copy, gone, pending]
    summary = daily_statistics(rows, start + timedelta(hours=11))
    assert summary['_id'] == start and summary['properties'] == 2 and summary['verified_properties'] == 1
    assert summary['sources']['willhaben'] == {'active': 2, 'verified': 1, 'pending': 1, 'withdrawn': 1}
    assert summary['districts']['1070'] == {'samples': 1, 'median_eur': 400000, 'median_eur_m2': 5245.9}
    copy.update(price_on_request=True, price_total=None)
    enquiry = daily_statistics(rows, start)
    assert enquiry['districts'] == {} and enquiry['sources']['immo_kurier']['on_request'] == 1
    copy.update(price_checked_at=start - timedelta(seconds=1))
    assert daily_statistics(rows, start)['districts'] == {}
    tomorrow = daily_statistics(rows, start + timedelta(days=1))
    assert tomorrow['_id'] != start and tomorrow['verified_properties'] == 0
    assert not tomorrow['sources']['willhaben'].get('withdrawn')
    gone.update(listing_status='active', taken_at=None, relist_events=[{'delisted_at': start}])
    assert daily_statistics(rows, start)['sources']['willhaben']['withdrawn'] == 1


def test_rendered_standard_offer_requires_consistent_detail_and_removal_evidence(monkeypatch):
    url = 'https://immobilien.derstandard.at/detail/12345678'
    row = dict(HOME, source_enum='derstandard', url=url, address='1070 Wien')
    mongo = Mock()
    mongo.sale_snapshots.return_value = [row]
    mongo.get_listing.return_value = row
    mongo.record_availability.return_value = 1
    driver = Mock(current_url=url)
    monkeypatch.setattr(DerStandardScraper, '_setup_selenium', lambda self: setattr(self, 'driver', driver))
    render = Mock()
    monkeypatch.setattr(DerStandardScraper, 'get_page_with_selenium', render)

    def check(*pages):
        render.side_effect = pages
        return check_source(mongo, 'derstandard', apply=True)

    def page(ask, label):
        home = {'@type': 'Apartment', 'floorSize': {'value': 76.25}, 'address': {'postalCode': '1070'}, 'numberOfRooms': 3}
        offer = {'priceCurrency': 'EUR', 'price': ask, 'businessFunction': {'@id': '#Sell'}}
        data = {'@type': 'RealEstateListing', 'mainEntity': home, 'offers': offer, 'url': url}
        return f"""<link rel="canonical" href="{url}"><h1>Wohnung</h1>
            <script type="application/ld+json">{json.dumps(data)}</script>
            <div class="sc-metadata-item"><span class="sc-metadata-label">Kaufpreis</span>
            <span class="sc-metadata-value">{label}</span></div>"""

    price = page(375000, '€ 375.000')
    enquiry = page(None, 'Preis auf Anfrage')
    gone = ('<h1>Bei uns findest du viel, nur diese Seite nicht...</h1>'
            '<p>Leider ist die Seite, nach der du suchst, nicht mehr verfügbar.</p>')
    assert check(RuntimeError('challenge'))['blocked'] == 1
    assert check(page(370000, '€ 375.000'))['unverified'] == 1
    assert check(price, enquiry)['unverified'] == 1
    assert check(gone, price)['unverified'] == 1
    mongo.record_availability.assert_not_called()
    mongo.correct_purchase_price.assert_not_called()
    assert check(price, price)['changed'] == 1
    fields = mongo.correct_purchase_price.call_args.args[1]
    assert fields['price_total'] == 375000 and fields['price_history'][0]['price_total'] == 390000
    assert check(enquiry, enquiry)['changed'] == 1
    fields = mongo.correct_purchase_price.call_args.args[1]
    assert fields['price_on_request'] and fields['price_total'] is None
    assert check(gone, gone)['removed'] == 1
    mongo.record_availability.assert_called_once()
    driver.quit.assert_called()


def test_wohnnet_redirect_requires_two_complete_matching_district_catalogues(monkeypatch):
    url = 'https://www.wohnnet.at/immobilien/wohnung-kauf-wien-1234567'
    mongo = Mock()
    mongo.sale_snapshots.return_value = [dict(HOME, url=url, source_enum='wohnnet')]
    mongo.record_availability.return_value = 1
    redirected = Mock(status_code=301, headers={'Location': '/immobilien/wohnungen/1070-wien/'})
    fetch = Mock()
    monkeypatch.setattr('daily_prices.fetch', fetch)

    def check(first, second, count=1):
        def page(ad):
            return Mock(status_code=200, content=(f'<title>{count} Eigentumswohnungen in 1070 Wien</title>'
                        f'<section id="result"><a href="/immobilien/wohnung-kauf-wien-{ad}"></a></section>').encode())
        fetch.side_effect = [redirected, redirected, page(first), page(second)]
        return check_source(mongo, 'wohnnet', apply=True)

    assert check(1234567, 1234567)['unverified'] == 1
    assert check(2345678, 3456789)['unverified'] == 1
    assert check(2345678, 2345678, count=2)['unverified'] == 1
    mongo.record_availability.assert_not_called()
    assert check(2345678, 2345678)['removed'] == 1


def test_wohnnet_sale_card_can_only_confirm_a_redirected_ads_unchanged_ask(monkeypatch):
    path = '/immobilien/wohnung-kauf-wien-1234567'
    row = dict(HOME, url='https://www.wohnnet.at' + path, source_enum='wohnnet',
               image_url='https://www.wohnnet.at/bilder/flat.jpg')
    mongo = Mock()
    mongo.sale_snapshots.return_value = [row]
    mongo.confirm_prices.return_value = mongo.record_availability.return_value = 1
    redirect = Mock(status_code=301, headers={'Location': '/immobilien/dachgeschosswohnungen/1070-wien/'})
    card = f"""<title>1 Eigentumswohnungen in 1070 Wien</title><section id="result">
        <a href="{path}" data-id="1234567" data-stat-id="1234567" title="{row['title']}" data-title="{row['title']}">
        <p class="h4">{row['title']}</p>1070 Wien<span class="badge">Wohnung</span><span class="badge">Kauf</span>
        <div class="realty-image"><img src="https://api.wohnnet.at/v1/images?path=%2Fbilder%2Fflat.jpg"></div>
        <img src="https://api.wohnnet.at/v1/images?path=%2Fbilder%2Fagency.jpg">
        <div class="realty-detail-area-rooms"><div><b>76</b> m²</div><div><b>3</b> Zimmer</div>
        <div class="text-right"><b>390.000 €</b></div></div></a></section>"""
    fetch = Mock()
    monkeypatch.setattr('daily_prices.fetch', fetch)
    monkeypatch.setattr('daily_prices.stale_calculations', lambda _: False)

    def check(first, second):
        fetch.side_effect = [redirect, redirect, *(Mock(status_code=200, content=html.encode())
                                                  for html in (first, second))]
        return check_source(mongo, 'wohnnet', apply=True)

    for changed in ('390.000', 'flat.jpg', '76</b>', '3</b>', 'data-id="1234567"', 'Wohnung'):
        invalid = card.replace(changed, 'other')
        assert check(card, invalid)['unverified'] == 1
    new = card.replace('390.000', '370.000')
    assert check(new, new)['unverified'] == 1
    mongo.confirm_prices.assert_not_called()
    assert check(card, card)['unchanged'] == 1
    mongo.confirm_prices.assert_called_once()
    old = dict(row, url=row['url'].replace('wohnung-kauf', 'alt-kauf'))
    mongo.sale_snapshots.return_value = [old, row]
    fetch.side_effect = [redirect, redirect, *(Mock(status_code=200, content=card.encode()) for _ in range(2)),
                         redirect, redirect]
    results = check_source(mongo, 'wohnnet', apply=True, recent=True)
    assert (results['unchanged'], results['unverified']) == (1, 1)
    mongo.sale_snapshots.return_value = [row]
    mongo.record_availability.assert_not_called()
    mongo.correct_purchase_price.assert_not_called()
    missing = card.replace('1234567', '2345678')
    assert check(missing, missing)['removed'] == 1
    # A later ad-wide withdrawal supersedes the first URL's recalculation.
    mongo.sale_snapshots.return_value = [row, old]
    mongo.get_listing.return_value = row
    mongo.record_availability.return_value = 2
    monkeypatch.setattr('daily_prices.stale_calculations', lambda _: True)
    detail = b'<h1>Home</h1><ol class="breadcrumb"><li>1070 Wien</li><li>Ad</li></ol>' \
             b'<section id="attributes-1"><div class="row"><div class="text-nowrap">Wohnen</div><div>76,25</div>' \
             b'<div class="text-nowrap">Kaufpreis</div><div>390000</div></div></section>'
    live = Mock(status_code=200, url=row['url'], content=detail)
    fetch.side_effect = [live, redirect, redirect,
                         *(Mock(status_code=200, content=missing.encode()) for _ in range(2))]
    assert check_source(mongo, 'wohnnet', apply=True)['removed'] == 2
    assert [r for r, _, _ in mongo.record_availability.call_args.args[0]] == [row, old]
    mongo.correct_purchase_price.assert_not_called()
    # A missing URL or a timeout leaves the other copy's own price evidence intact.
    mongo.record_availability.return_value = 1
    gone = Mock(status_code=404, url=old['url'])
    for pair, replies in [([row, old], [live, gone]), ([old, row], [gone, live]), ([old, row], [Timeout(), live])]:
        mongo.sale_snapshots.return_value = pair
        fetch.side_effect = replies
        results = check_source(mongo, 'wohnnet', apply=True)
        assert results['recalculated'] == 1
        assert results['removed'] == int(gone in replies)
        assert results['unverified'] == int(gone not in replies)


def test_price_snapshot_restarts_one_interrupted_read_without_partial_results():
    def interrupted():
        yield dict(HOME, _id='outdated')
        raise NetworkTimeout('getMore')

    mongo = object.__new__(MongoDBHandler)
    mongo.collection = Mock()
    mongo.collection.find.side_effect = [interrupted(), [HOME]]
    assert mongo.sale_snapshots('willhaben') == [HOME]
    mongo.collection.find.side_effect = [interrupted(), interrupted()]
    with pytest.raises(NetworkTimeout):
        mongo.sale_snapshots()


@pytest.mark.integration
def test_scheduled_snapshots_read_every_ad_in_bounded_batches():
    uri = os.getenv('MONGODB_URI', '')
    if not uri.startswith(('mongodb://localhost:', 'mongodb://127.0.0.1:')):
        pytest.skip('Requires local MongoDB')
    batches = []

    class BatchSizes(monitoring.CommandListener):
        def started(self, event):
            pass

        def failed(self, event):
            pass

        def succeeded(self, event):
            if event.command_name in ('find', 'getMore'):
                cursor = event.reply['cursor']
                batches.append(len(cursor.get('firstBatch', cursor.get('nextBatch'))))

    with MongoClient(uri, event_listeners=[BatchSizes()]) as client:
        db = object.__new__(MongoDBHandler)
        homes = db.collection = client.immo_ci['prices_' + uuid4().hex]
        try:
            ids = homes.insert_many([dict(HOME, url=URL.replace('123', str(i))) for i in range(501)]).inserted_ids
            for read in (lambda: db.sale_snapshots('willhaben'), db.sale_snapshots, db.active_listing_snapshots):
                batches.clear()
                assert {row['_id'] for row in read()} == set(ids)
                assert max(batches) <= 100
        finally:
            homes.drop()
