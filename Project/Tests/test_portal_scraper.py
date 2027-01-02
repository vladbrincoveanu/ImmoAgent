"""Small HTML samples keep the live Vienna publishers out of CI."""
import sys
import time
from pathlib import Path
from unittest.mock import MagicMock, patch

import pytest
import requests
from bs4 import BeautifulSoup
from pymongo import ReturnDocument

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from Application import main
from Application.scraping.ad_photos import ad_photos
from Application.rating_calculator import calculate_floor_level, calculate_potential_growth_rating
from Application.scraping.field_extractors import apply_bank_score
from Application.scraping.portal_scraper import PortalScraper, number, parse_ad
from Application.scraping.purchase_quality import NEWSPAPERS, PORTALS, detail_link
from Domain.listing import Listing
from Domain.sources import Source
from Integration.mongodb_handler import MongoDBHandler

AD = '/immobilien/helle-wohnung-HB7PYR'
NEWS = """
<h1>2 Zimmer mit Balkon</h1>
<div itemprop="broker"><span itemprop="legalName">Wien Muster GmbH</span></div>
<div class="js-map-single" data-center='{"lat":48.27,"lon":16.4}'></div>
<div class="col-expose-details">
  <div class="col-label">Adresse</div><div class="col-value">1210 Floridsdorf</div>
  <div class="col-label">Immobilientyp</div><div class="col-value">Wohnung, Terrasse</div>
  <div class="col-label">Kaufpreis</div><div class="col-value">€ 349.500,00</div>
  <div class="col-label">Zimmer</div><div class="col-value">2,5</div>
  <div class="col-label">Wohnfläche</div><div class="col-value">62,5 m<sup>2</sup></div>
  <div class="col-label">Heizwärmebedarf</div><div class="col-value">30.5 kWh/m<sup>2</sup>a</div>
  <div class="col-label">Gesamtenergieeffizienz-Faktor</div><div class="col-value">0,87</div>
  <div class="col-label">Klasse Heizwärmebedarf</div><div class="col-value">B</div>
  <div class="col-label">Provision für Käufer</div><div class="col-value">3%</div>
  <div class="col-label">Verfügbarkeit (Freitext)</div><div class="col-value">Ende 2028</div>
</div>"""
FMH = """
<h1>Neue Wohnung</h1><div id="objektdetailContainer">
<img class="sliderGal" src="//media.findmyhome.at/apartment.jpg"><table>
<tr><td>Immobilienart:</td><td>Wohnung - Eigentum</td></tr>
<tr><td>Anschrift:</td><td>Neugasse 1, 1070 Wien</td></tr>
<tr><td>Zimmer:</td><td>3.0</td></tr>
<tr><td>Fläche:</td><td>75,5 m²</td></tr>
<tr><td>Kaufpreis:</td><td>450.000 €</td></tr>
</table></div>"""


def response(url, body, status=200):
    result = requests.Response()
    result.status_code, result.url = status, url
    result._content = ('<meta charset="utf-8">' + body).encode()
    return result


@pytest.mark.parametrize('source', NEWSPAPERS)
def test_newspaper_discovery_and_verified_detail_share_one_parser(source):
    base = PORTALS[source][0]
    url = detail_link(source, AD)
    assert url.startswith('https://' + NEWSPAPERS[source] + '/')
    mongo = MagicMock()
    mongo.recently_scraped_urls.return_value = set()
    scraper = PortalScraper(source, mongo, {})
    links = ''.join(f'<a href="{href}"></a>' for href in (
        AD, AD + '?ref=home', '//other.invalid' + AD, 'https://[bad', '/kaufen/wohnung/wien'))
    with patch.object(scraper.session, 'get', side_effect=[response(base, links), response(url, NEWS)]) as get, \
         patch('Application.scraping.purchase_scan.smart_sleep'):
        ad, = scraper.scrape_search_results(base, 1)
    assert get.call_count == 2 and get.call_args.kwargs['allow_redirects'] is False
    mongo.recently_scraped_urls.assert_called_once_with([url])
    mongo.insert_listing.assert_not_called()
    assert ad.url == ad.validated_url == url and ad.source == Source(source)
    assert (ad.bezirk, ad.price_total, ad.area_m2, ad.rooms) == ('1210', 349500, 62.5, 2.5)
    assert ad.agency_name == 'Wien Muster GmbH' and ad.available_from == 'Ende 2028'
    assert ad.coordinate_source == 'publisher' and ad.coordinates.lat == 48.27
    assert ad.energy_class == 'B' and ad.hwb_class_verified and ad.maklerprovision_pct == 3
    assert (ad.hwb_value, ad.fgee_value) == (30.5, 0.87)
    assert ad.estimated_equity_eur == round(ad.price_total * ad.estimated_down_pct / 100)
    assert ad.bank_score_confidence == 'medium'


def test_bank_estimate_preserves_explicit_fields_and_fills_gaps_from_text():
    ad = Listing(detail_link('tips', AD), Source.TIPS, price_total=300000, lift_present=False,
                 roof_renovated=True, window_type='holz-alu')
    apply_bank_score(ad, 'Aufzug, Kunststofffenster und Einbauküche')
    assert ad.lift_present is False and ad.roof_renovated is True
    assert ad.window_type == 'holz-alu' and ad.kitchen_included is True
    assert ad.estimated_equity_eur == round(ad.price_total * ad.estimated_down_pct / 100)


def test_search_skips_a_rental_and_keeps_the_verified_purchase():
    mongo = MagicMock()
    mongo.recently_scraped_urls.return_value = set()
    links = f'<a href="{AD}"></a><a href="{AD}2"></a>'
    sale = detail_link('tips', AD + '2')
    pages = [response(PORTALS['tips'][0], links), response(detail_link('tips', AD), NEWS.replace('Kaufpreis', 'Miete')),
             response(sale, NEWS)]
    with patch('requests.Session.get', side_effect=pages), patch('Application.scraping.purchase_scan.smart_sleep'):
        ads, source, healthy, blocked = main.scrape_portal('tips', mongo, {'quick_scan': True}, 1)
    assert source == 'tips' and healthy and not blocked
    assert [ad.validated_url for ad in ads] == [sale]


def test_retry_fetches_each_first_party_detail_once_under_its_canonical_url():
    url = detail_link('tips', AD)
    scraper = PortalScraper('tips', MagicMock(), {})
    scraper.mongo.claim_partial_purchases.return_value = [
        'https://other.invalid' + AD, 'https://[bad', AD, PORTALS['tips'][0], url + '/?ref=home#images', url + '?a=1',
    ]
    ads = []
    with patch.object(main, 'smart_sleep'), patch.object(scraper.session, 'get', return_value=response(url, NEWS)) as get:
        main.retry_partial_purchases(scraper, 'tips', ads)
    get.assert_called_once_with(url, timeout=15, allow_redirects=False)
    assert [ad.validated_url for ad in ads] == [url]
    assert detail_link('ohne_makler', '/immobilie/123') == 'https://www.ohne-makler.at/immobilie/123/'


@pytest.mark.parametrize('timeout', [requests.ConnectTimeout, requests.ReadTimeout])
def test_findmyhome_retries_timeouts_on_search_and_detail(timeout):
    base = PORTALS['findmyhome'][0]
    url = detail_link('findmyhome', '/1234567')
    scraper = PortalScraper('findmyhome', MagicMock(), {})
    with patch('Application.scraping.portal_scraper.time.sleep') as wait, \
         patch.object(scraper.session, 'get', side_effect=[
             timeout(), response(base, '<a href="/1234567"></a>'),
             timeout(), response(url, FMH),
         ]) as get:
        assert list(scraper.listing_pages(base, 1)) == [(1, [url])]
        assert scraper.scrape_single_listing(url).validated_url == url
    assert wait.call_count == 2
    assert [c.kwargs['timeout'] for c in get.call_args_list] == [15, 30, 15, 30]
    assert [c.args[0] for c in get.call_args_list] == [base, base, url, url]
    assert all(c.kwargs['allow_redirects'] is False for c in get.call_args_list)


@pytest.mark.parametrize('error, requests_expected', [
    (requests.ConnectTimeout(), 2), (requests.ReadTimeout(), 2), (403, 1), (429, 1),
])
def test_findmyhome_persistent_failure_stays_visible(error, requests_expected):
    base = PORTALS['findmyhome'][0]
    scraper = PortalScraper('findmyhome', MagicMock(), {})
    failure = response(base, '', error) if isinstance(error, int) else error
    with patch('Application.scraping.portal_scraper.time.sleep'), \
         patch.object(scraper.session, 'get', side_effect=[failure] * 3) as get:
        assert list(scraper.listing_pages(base, 1)) == []
    assert get.call_count == requests_expected
    assert not scraper.source_available
    assert scraper.blocked == (error in (403, 429))


def test_findmyhome_relative_photo_and_decimal_rooms():
    url = detail_link('findmyhome', '/1234567')
    ad = parse_ad('findmyhome', url, BeautifulSoup(FMH, 'html.parser'))
    assert (ad.price_total, ad.area_m2, ad.rooms) == (450000, 75.5, 3)
    assert ad.image_url == 'https://media.findmyhome.at/apartment.jpg'
    assert ad.address == 'Neugasse 1, 1070 Wien'
    assert not parse_ad('findmyhome', url, BeautifulSoup(FMH.replace('Eigentum', 'Miete'), 'html.parser'))


def test_findmyhome_uses_https_for_immformer_gallery_photos_only():
    url = detail_link('findmyhome', '/1234567')
    photo = 'http://media01.immformer.com/immformer/MediaService?scale=1234&width=800'
    html = FMH.replace('//media.findmyhome.at/apartment.jpg', photo)
    ad = parse_ad('findmyhome', url, BeautifulSoup(html, 'html.parser'))
    assert ad.image_url == photo.replace('http:', 'https:')
    other = html.replace('media01.immformer.com', 'media01.immformer.com.example.org')
    assert parse_ad('findmyhome', url, BeautifulSoup(other, 'html.parser')).image_url is None


def test_wohnnet_and_ohne_makler_use_labelled_living_area():
    html = """<h1>Altbau</h1><ol class="breadcrumb"><li>1190 Wien</li><li>Ad</li></ol>
        <section id="attributes-1"><div class="row">
        <div class="text-nowrap">Wohnen</div><div>72,25 m²</div>
        <div class="text-nowrap">Kaufpreis</div><div>€ 470.000</div></div></section>"""
    url = detail_link('wohnnet', '/immobilien/wohnung-kauf-wien-123')
    home = parse_ad('wohnnet', url, BeautifulSoup(html, 'html.parser'))
    assert home.area_m2 == 72.25 and home.price_total == 470000
    html = """<div><h1>Altbau</h1><a>1190 Wien</a></div>
        <table><tr><td>Objektart</td><td>Wohnung</td></tr>
        <tr><td>Kaufpreis</td><td>320.000 €</td></tr></table>
        <b>66 m²</b><span>Wohnfläche</span><b>3</b><span>Zimmer</span>"""
    url = detail_link('ohne_makler', '/immobilie/123/')
    home = parse_ad('ohne_makler', url, BeautifulSoup(html, 'html.parser'))
    assert (home.price_total, home.area_m2, home.rooms) == (320000, 66, 3)
    assert number('€ 345.000 bis € 380.000') is None


@pytest.mark.parametrize('costs,vat,expected', [
    ('125,13 €', '12,51 €', 137.64), ('255,27 €', '25,53 €', 280.8),
    ('130,84 €', '19,29 €', 143.92),  # This VAT includes 20 percent on the heating costs.
    ('153,93 €', None, 153.93), ('153,93 €', '0,00 €', 153.93), (None, '12,51 €', None),
])
def test_wohnnet_running_costs_include_the_vat_listed_beside_them(costs, vat, expected):
    rows = [('Wohnen', '46,87 m²'), ('Kaufpreis', '€ 310.000'), ('Betriebskosten', costs), ('MWSt.', vat)]
    html = '<h1>Altbau</h1><ol class="breadcrumb"><li>1190 Wien</li><li>Ad</li></ol><section id="attributes-1"><div class="row">'
    html += ''.join(f'<div class="text-nowrap">{label}</div><div><b>{value}</b></div>' for label, value in rows if value) + '</div></section>'
    home = parse_ad('wohnnet', detail_link('wohnnet', '/immobilien/wohnung-kauf-wien-123'), BeautifulSoup(html, 'html.parser'))
    assert home.betriebskosten == expected


@pytest.mark.parametrize('before,after', [
    ('1210', '2110'), ('Kaufpreis', 'Miete'), ('Wohnung, Terrasse', 'Haus'),
    ('2 Zimmer', 'Versteigerung'), ('2 Zimmer', 'Anzeige wurde entfernt'),
])
def test_unrelated_and_withdrawn_ads_do_not_enter_purchases(before, after):
    url = detail_link('tips', AD)
    scraper = PortalScraper('tips', MagicMock(), {})
    with patch.object(scraper.session, 'get', return_value=response(url, NEWS.replace(before, after))) as get:
        assert scraper.scrape_single_listing(url) is None
        assert scraper.scrape_single_listing('https://other.invalid' + AD) is None
        get.assert_called_once()
        get.return_value = response(url, NEWS, 302)
        assert scraper.scrape_single_listing(url) is None


@pytest.mark.parametrize('source,params', [
    ('wohnnet', {'seite': 2}), ('findmyhome', {'entry': 20}), ('tips', {'page': 2}), ('ohne_makler', None)
])
def test_paging_uses_publisher_offsets(source, params):
    base = PORTALS[source][0]
    path = {'wohnnet': '/immobilien/wohnung-kauf-wien-123', 'findmyhome': '/1234567',
            'ohne_makler': '/immobilie/123/'}.get(source, AD)
    scraper = PortalScraper(source, MagicMock(), {})
    with patch('Application.scraping.portal_scraper.smart_sleep'), \
         patch.object(scraper.session, 'get', return_value=response(base, f'<a href="{path}"></a>')) as get:
        assert list(scraper.listing_pages(base, 5)) == [(1, [detail_link(source, path)])]
    assert get.call_count == (2 if params else 1)
    assert get.call_args.kwargs['params'] == (params or {})


def test_quick_scan_stops_on_rate_limit_no_backlog_or_next_page():
    mongo = MagicMock()
    mongo.recently_scraped_urls.return_value = set()
    base = PORTALS['tips'][0]
    links = f'<a href="{AD}"></a><a href="{AD}2"></a>'
    with patch('Application.scraping.purchase_scan.smart_sleep'), \
         patch('requests.Session.get', side_effect=[response(base, links), response(base, '', 429)]) as get:
        assert main.scrape_portal('tips', mongo, {'quick_scan': True}, 1) == ([], 'tips', False, True)
    assert get.call_count == 2
    mongo.claim_partial_purchases.assert_not_called()
    mongo.stale_purchase_urls.assert_not_called()


def test_daily_cache_does_one_lookup_and_keeps_incomplete_or_expired_ads_pending():
    handler = object.__new__(MongoDBHandler)
    handler.collection = MagicMock()
    now = time.time()
    handler.collection.find.return_value = [
        dict(url='current', processed_at=now, price_total=300000, area_m2=70),
        dict(url='missing', processed_at=now, area_m2=70),
        dict(url='stale', processed_at=now - 86401, price_total=300000, area_m2=70),
    ]
    urls = ['current', 'missing', 'stale']
    assert handler.recently_scraped_urls(urls) == {'current'}
    handler.collection.find.assert_called_once()
    assert handler.collection.find.call_args.args[0]['url'] == {'$in': urls}


def _coverage_mongo():
    mongo = object.__new__(MongoDBHandler)
    state = {}
    meta = mongo.source_meta_collection = MagicMock()

    def add(key, update, upsert, return_document):
        assert upsert and return_document is ReturnDocument.AFTER
        state[key['_id']] = state.get(key['_id'], 0) + update['$inc']['failures']
        return {'failures': state[key['_id']]}

    meta.find_one_and_update.side_effect = add
    meta.update_one.side_effect = lambda key, update, upsert: state.update(
        {key['_id']: update['$set']['failures']})
    mongo.has_purchase_observation = MagicMock(return_value=True)
    return mongo


def test_publisher_fails_the_run_once_per_outage_on_its_third_failure(caplog):
    mongo = _coverage_mongo()
    healthy = dict(source_available=True, listings=[])
    down = dict(source_available=False, listings=[])
    results = {'tips': healthy, 'derstandard': down}
    main.check_purchase_coverage(mongo, results, 100000)
    assert 'Incomplete purchase coverage: derstandard' in caplog.text
    main.check_purchase_coverage(mongo, results, 100000)
    # A run that does not read the publisher leaves its count alone.
    main.check_purchase_coverage(mongo, {'tips': healthy}, 100000)
    with pytest.raises(RuntimeError, match='Incomplete purchase coverage: derstandard$'):
        main.check_purchase_coverage(mongo, results, 100000)
    # The outage is already reported. It must not keep later scans red.
    caplog.clear()
    main.check_purchase_coverage(mongo, results, 100000)
    assert 'Incomplete purchase coverage: derstandard' in caplog.text
    main.check_purchase_coverage(mongo, {'derstandard': healthy}, 100000)
    # Two more failures pass only if the success above reset the count.
    for _ in range(2):
        main.check_purchase_coverage(mongo, results, 100000)
    # A search that answers but saves nothing counts as a failure too.
    mongo.has_purchase_observation.return_value = False
    with pytest.raises(RuntimeError, match='derstandard'):
        main.check_purchase_coverage(mongo, {'derstandard': healthy}, 100000)


def test_willhaben_fails_the_run_only_without_a_valid_listing_in_the_last_day(caplog):
    mongo = _coverage_mongo()
    results = {'willhaben': dict(source_available=False, listings=[])}
    for _ in range(4):
        main.check_purchase_coverage(mongo, results, 100000)
    assert 'Incomplete purchase coverage: willhaben' in caplog.text
    mongo.has_purchase_observation.assert_called_with(100000 - 86400, None, source='willhaben')
    mongo.has_purchase_observation.return_value = False
    with pytest.raises(RuntimeError, match='Incomplete purchase coverage: willhaben'):
        main.check_purchase_coverage(mongo, results, 100000)


def test_source_selection_and_depth():
    assert main.parse_args(['--sources', 'tips,wohnnet,tips']).sources == ['tips', 'wohnnet']
    assert main.parse_args(['--immo-kurier-only']).sources == ['immo_kurier']
    assert main.parse_args(['--ohne-makler-only']).sources == ['ohne_makler']
    for args in (['--sources', 'unknown'], ['--max-pages', '0'],
                 ['--quick-scan', '--deep-scan'], ['--purchase-refresh', '--genossenschaft-only']):
        with pytest.raises(SystemExit):
            main.parse_args(args)


def test_rating_handles_optional_and_text_fields(caplog):
    assert calculate_floor_level({'floor': '2. Stock'}) == 2
    assert calculate_floor_level({'floor': '11. OG'}) == 11
    calculate_potential_growth_rating({'condition': None, 'bezirk': '1070'})
    assert not caplog.records


def test_warm_page_with_an_unpriced_development_skips_it_without_failing_discovery():
    mongo = MagicMock()
    mongo.recently_scraped_urls.return_value = {detail_link('tips', AD)}
    links = f'''<a href="{AD}"></a><div class="card">
        <a href="{AD}2"></a><div class="fw-bold">Preis auf Anfrage</div></div>'''
    with patch('requests.Session.get', return_value=response(PORTALS['tips'][0], links)) as get:
        assert main.scrape_portal('tips', mongo, {'quick_scan': True}, 1) == ([], 'tips', True, False)
    assert get.call_count == 1
    mongo.recently_scraped_urls.assert_called_once_with([detail_link('tips', AD)])


def test_single_timeout_continues_but_repeated_failure_stops_the_publisher():
    mongo = MagicMock()
    mongo.recently_scraped_urls.return_value = set()
    links = ''.join(f'<a href="{AD}{i}"></a>' for i in range(5))
    base = PORTALS['tips'][0]
    second = detail_link('tips', AD + '1')
    pages = [response(base, links), requests.Timeout(), response(second, NEWS),
             requests.Timeout(), requests.ConnectionError()]
    with patch('requests.Session.get', side_effect=pages) as get, patch('Application.scraping.purchase_scan.smart_sleep'):
        ads, source, healthy, blocked = main.scrape_portal('tips', mongo, {'quick_scan': True}, 1)
    assert source == 'tips' and [ad.url for ad in ads] == [second]
    assert not healthy and not blocked and get.call_count == len(pages)


def test_common_buyer_limits_are_inclusive():
    rules = {'districts': ['1210'], 'rooms_min': 2.5, 'price_max': 349500, 'area_m2_min': 62.5}
    scraper = PortalScraper('tips', MagicMock(), rules)
    home = parse_ad('tips', detail_link('tips', AD), BeautifulSoup(NEWS, 'html.parser'))
    assert scraper.meets_criteria(home)
    home.rooms = 2
    assert not scraper.meets_criteria(home)
    home.rooms, home.bezirk = 3, '1220'
    assert not scraper.meets_criteria(home)


@pytest.mark.parametrize('source,url,page,expected', [
    ('immo_kurier', 'https://www.dibeo.at/expose/1', '<bb-thumbnails>' + ''.join(
        f'<picture><source type="image/webp" srcset="https://asset.dibeo.at/{n}/tiny-webp/a.webp">'
        f'<source type="image/jpeg" srcset="https://asset.dibeo.at/{n}/tiny-jpeg/a.jpeg"></picture>' for n in (1, 2, 1))
     + '</bb-thumbnails>', ['https://asset.dibeo.at/1/big-webp/a.webp', 'https://asset.dibeo.at/2/big-webp/a.webp']),
    ('wohnnet', 'https://www.wohnnet.at/immobilien/a-1', '<div id="imageSlideShow">'
     '<img src="https://api.wohnnet.at/v1/images/?path=/bilder/a.jpg&amp;width=687"></div><img src="/logo.png?path=/logo.png">',
     ['https://www.wohnnet.at/bilder/a.jpg']),
    ('findmyhome', 'https://www.findmyhome.at/1', '<div id="objektdetailContainer"><img class="sliderGal" src="//media.findmyhome.at/a.jpg">'
     '<img class="sliderGal" src="http://media01.immformer.com/immformer/MediaService?id=1"></div>',
     ['https://media.findmyhome.at/a.jpg', 'https://media01.immformer.com/immformer/MediaService?id=1']),
    ('tips', 'https://immobilien.tips.at/a', """<div class="photo-gallery" data-items='[{"src":"https://cmcdn.de/a;"},{"src":"https://cmcdn.de/b;"}]'></div>""",
     ['https://cmcdn.de/a;', 'https://cmcdn.de/b;']),
    ('ohne_makler', 'https://www.ohne-makler.at/immobilie/1/', '<a class="glightbox" data-glightbox="type: image;" href="https://x.net/?exp=1"></a>' * 2,
     ['https://www.ohne-makler.at/immobilie/1/picture/0/full.jpg', 'https://www.ohne-makler.at/immobilie/1/picture/1/full.jpg']),
    ('immo_sn', 'https://immo.sn.at/a', '<div class="photo-gallery"><img src="https://cmcdn.de/a"></div>', []),
    ('tips', 'https://immobilien.tips.at/a', '<div class="photo-gallery" data-items="broken"></div>', []),
])
def test_gallery_keeps_each_photo_once_in_the_publishers_order(source, url, page, expected):
    assert ad_photos(source, BeautifulSoup(page, 'html.parser'), url) == expected


def test_findmyhome_keeps_numeric_energy_and_late_disclosures():
    html = FMH + ('<div id="show_1_beschreibung">Beschreibung</div>'
                  '<div id="show_1_desc">' + 'Wohnung ' * 600 + 'Unbefristet vermietet.</div>'
                  '<div id="energieausweis2">Heizwärmebedarf in kWh/m²/Jahr: 90,3</div>')
    ad = parse_ad('findmyhome', detail_link('findmyhome', '/1234567'), BeautifulSoup(html, 'html.parser'))
    assert ad.hwb_value == 90.3
    assert ad.description.endswith('Unbefristet vermietet.')


@pytest.mark.parametrize('block', [
    # The portal's own markup on 2 January 2027, including its spelling of "Heizwärmebedarf".
    'Energieausweis-Art: BEDARF<br />Heizw&auml;rmebedarf in kWh/m2/Jahr: 134.6<br />Klasse f&uuml;r Heizw&auml;rmebdarf: D<br />'
    'Gesamtenergieeffizienz-Faktor: 2.32<br />Klasse f&uuml;r Gesamtenergieeffizienz-Faktor: D<br />',
    'Energieausweis-G&uuml;ltigkeit: 2029-11-28<br />Heizw&auml;rmebedarf in kWh/m2/Jahr: 134.6<br />Klasse f&uuml;r Heizw&auml;rmebedarf: D<br />',
    'Heizw&auml;rmebedarf in kWh/m2/Jahr: 134.6<br />Klasse f&uuml;r Gesamtenergieeffizienz-Faktor: D<br />',
])
def test_findmyhome_reads_the_heating_demand_before_its_class(block):
    html = FMH + f'<div id="energieausweis2"><span>{block}</span></div>'
    ad = parse_ad('findmyhome', detail_link('findmyhome', '/1234567'), BeautifulSoup(html, 'html.parser'))
    assert ad.hwb_value == 134.6


def _ad_with_description(source, description, structured=None, grade='C'):
    """Both publishers' own markup, with an optional structured HWB reading."""
    if source == 'findmyhome':
        html = FMH.replace('</table>', f'<tr><td>HWB-Energieeffizienzklasse:</td><td>{grade}</td></tr>'
                           '<tr><td>fGEE:</td><td>1,45</td></tr></table>')
        html += f'<div id="show_1_desc">{description}</div>'
        if structured is not None:
            html += f'<div id="energieausweis2">Heizwärmebedarf in kWh/m²/Jahr: {structured}</div>'
        path, facts = '/1234567', (450000, 75.5, 3)
    else:
        html = NEWS.replace('0,87', '1,45').replace('col-value">B<', f'col-value">{grade}<')
        row = '<div class="col-label">Heizwärmebedarf</div><div class="col-value">30.5 kWh/m<sup>2</sup>a</div>'
        assert row in html
        html = html.replace(row, '' if structured is None else row.replace('30.5', structured))
        html += f'<div id="eac-data-descriptions">{description}</div>'
        path, facts = AD, (349500, 62.5, 2.5)
    ad = parse_ad(source, detail_link(source, path), BeautifulSoup(html, 'html.parser'))
    assert (ad.price_total, ad.area_m2, ad.rooms) == facts
    assert ad.fgee_value == 1.45
    return ad


@pytest.mark.parametrize('source', ['findmyhome', 'immo_sn'])
@pytest.mark.parametrize('description,expected', [
    ('Ruhige Lage. HWB: 90,3 kWh/m²a', 90.3),
    ('Heizwärmebedarf: 90.3 kWh/m²/Jahr', 90.3),
    ('Heizwärmebedarf (HWB): 90,3 kWh/m<sup>2</sup>a, Klasse C, fGEE: 1,45, EEB: 120 kWh/m²a', 90.3),
    ('HWB 90,3. Kaufpreis 450.000 €. HWB: 90,3 kWh/(m²a)', 90.3),
    ('HWB: 90,375 kWh/m²a', 90.375),
    ('HWB: 90,3 kWh/m² pro Jahr', 90.3),
    ('HWB (kWh/m²/Jahr): 90.3', 90.3),
    ('Heizwärmebedarf in kWh/m²/Jahr: 90.3', 90.3),
    ('HWB: 90,3 kWh/m²a HWB-Klasse C 3 Zimmer', 90.3),
    ('HWB beträgt 90,3 kWh/m²a', 90.3),
    ('HWB: 90.3 kWh/m²/Jahr. Warmwasser: 15 kWh/m²a.', 90.3),
    ('HWB: 30 kWh/m²a – 2 Zimmer', 30),
    ('HWB: 30 kWh/m²a. Top 2: 50 m² Wohnfläche', 30),
    ('HWB: 30 kWh/m²a – 350.000 €', 30),
    ('HWB Ref,SK: C, 90,3 kWh/m²a, Top 5, 3. Stock, Zimmer: 3, Baujahr 1990, 450.000 €', 90.3),
    # Another figure, a missing unit or a bare class is not a heating demand.
    ('HWB: C, fGEE: 1,45, EEB: 120 kWh/m²a', None),
    ('Energieklasse C. Endenergiebedarf: 90,3 kWh/m²a', None),
    ('HWB: 90,3', None),
    ('HWB: 90,3 kWh/m²', None),
    ('HWB: 90 €', None),
    # Ranges and differing readings.
    ('HWB: 30 - 50 kWh/m²a', None),
    ('HWB: 30 kWh/m²a bis 50 kWh/m²a', None),
    ('HWB: 90,3 kWh/m²a, nach Sanierung 40 kWh/m²a', None),
    ('HWB: 90,3 kWh/m²a. Heizwärmebedarf: 40 kWh/m²/Jahr', None),
    ('HWB: 90,3 kWh/m²a. HWB: 30-50', None),
    ('HWB: 30 kWh/m²a bis max. 50', None),
    ('HWB: 30 kWh/m²a – ca. 50', None),
    ('HWB: 30 kWh/m²a – bis zu 50', None),
    ('HWB: 30 kWh/(m²a) – 50', None),
    ('HWB: 90,3 kWh/m²a. HWB: −40', None),
    ('HWB: 90,3 kWh/m²a, HWB: ca. 40', None),
    ('HWB: 30 kWh/m²a oder 50', None),
    ('HWB: 90,3 kWh/m²a. HWB: von 30 bis 50', None),
    ('HWB: 30 kWh/m²a (Haus A) bzw. 50 (Haus B)', None),
    ('HWB (kWh/m²a): 30 - 50', None),
    ('HWB: 30 kWh/m²a (Top 1) / 50 (Top 2)', None),
    ('HWB: 30 kWh/m²a, Top 2: 50', None),
    ('HWB: 30 kWh/m²a. Top 2: 50', None),
    ('HWB: 30 kWh/m²a. Top 2: 50 laut Energieausweis', None),
    ('HWB: 30 kWh/m²a bis 50 laut Energieausweis', None),
    ('HWB: 30 kWh/m²a – 50 laut Energieausweis', None),
    ('HWB: 30 kWh/m²a (Bestand) bis 50 laut Energieausweis', None),
    ('HWB: 90,3 kWh/m²a. HWB: Klasse C, 40', None),
    ('HWB: 30 kWh/m²a. HWB: Klasse C 40', None),
    ('HWB (kWh/m²/Jahr): 1 200', None),
    ('HWB (kWh/m²/Jahr): 90 €', None),
    ('HWB (kWh/m²a): 30,- EUR', None),
    # Invalid values.
    ('HWB: 0 kWh/m²a', None),
    ('HWB: -90,3 kWh/m²a', None),
    ('HWB: 1.200 kWh/m²a', None),
    ('HWB: 1200 kWh/m²a', None),
])
def test_description_supplies_one_labelled_annual_hwb(source, description, expected):
    ad = _ad_with_description(source, description)
    assert ad.hwb_value == expected
    assert ad.energy_class == 'C' and ad.hwb_class_verified


@pytest.mark.parametrize('source', ['findmyhome', 'immo_sn'])
def test_description_hwb_only_replaces_an_unusable_structured_reading(source):
    text = 'HWB: 90,3 kWh/m²a'
    assert _ad_with_description(source, text, '45,2').hwb_value == 45.2
    assert _ad_with_description(source, text, '45.250').hwb_value == 45.25
    if source == 'findmyhome':
        assert _ad_with_description(source, text, '45,2 fGEE: 1,45').hwb_value == 45.2
        assert _ad_with_description(source, text, '45,2 Klasse Heizwärmebedarf: C fGEE: 1,45').hwb_value == 45.2
        assert _ad_with_description(source, text, '45,2 Energieeffizienzklasse: C').hwb_value == 45.2
    for unusable in ('0', '30 - 50', '30 bis 50', '1.200', '1.200,50', '30 … 50', '30 beziehungsweise 50', '30 €/m²'):
        ad = _ad_with_description(source, text, unusable)
        assert (ad.hwb_value, ad.energy_class, ad.hwb_class_verified) == (90.3, 'C', True)
        assert _ad_with_description(source, 'Ruhige Lage.', unusable).hwb_value is None
    assert _ad_with_description(source, text, grade='H').energy_class is None


@pytest.mark.parametrize('source', ['findmyhome', 'immo_sn'])
def test_annual_unit_does_not_disambiguate_a_thousands_separator(source):
    if source == 'findmyhome':
        html = FMH.replace('</table>', '<tr><td>HWB:</td><td>1.200 kWh/m²/Jahr</td></tr></table>')
        html += '<div id="show_1_desc">HWB: 90,3 kWh/m²a</div>'
        path = '/1234567'
    else:
        html = NEWS.replace('30.5 kWh/m<sup>2</sup>a', '1.200 kWh/m²/Jahr')
        html += '<div id="eac-data-descriptions">HWB: 90,3 kWh/m²a</div>'
        path = AD
    ad = parse_ad(source, detail_link(source, path), BeautifulSoup(html, 'html.parser'))
    assert ad.hwb_value == 90.3


@pytest.mark.parametrize('block,expected', [
    ('45,2', (45.2, 'C')), ('0', (45.2, 'C')), ('30 - 50', (45.2, 'C')), ('40', (None, None)),
    ('30 … 50', (45.2, 'C')), ('30 beziehungsweise 50', (45.2, 'C')), ('30 €/m²', (45.2, 'C'))])
def test_findmyhome_table_and_certificate_block_are_both_evidence(block, expected):
    html = FMH.replace('</table>', '<tr><td>HWB:</td><td>45,2</td></tr>'
                       '<tr><td>HWB-Energieeffizienzklasse:</td><td>C</td></tr></table>')
    html += (f'<div id="energieausweis2">Heizwärmebedarf in kWh/m²/Jahr: {block}</div>'
             '<div id="show_1_desc">HWB: 90,3 kWh/m²a</div>')
    ad = parse_ad('findmyhome', detail_link('findmyhome', '/1234567'), BeautifulSoup(html, 'html.parser'))
    assert (ad.hwb_value, ad.energy_class) == expected


@pytest.mark.parametrize('second,expected', [('90,3', (None, None)), ('0', (30.5, 'B')), ('k.A.', (30.5, 'B'))])
def test_description_does_not_override_two_structured_hwb_fields(second, expected):
    html = NEWS.replace('<div class="col-label">Provision', '<div class="col-label">HWB</div>'
                        f'<div class="col-value">{second}</div><div class="col-label">Provision')
    html += '<div id="eac-data-descriptions">HWB: 90,3 kWh/m²a</div>'
    ad = parse_ad('immo_sn', detail_link('immo_sn', AD), BeautifulSoup(html, 'html.parser'))
    assert (ad.hwb_value, ad.energy_class) == expected
