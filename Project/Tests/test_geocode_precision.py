import json
import os
import sys
from pathlib import Path

import pytest

sys.path.insert(0, os.path.join(os.path.dirname(__file__), '..'))
from Application.helpers.geocoding import geocode_listing


@pytest.mark.parametrize('address, expected', [
    ('1220 Wien', 'none'),
    ('Lange Allee, 1220 Wien', 'street'),
    ('1220 Wien, Lange Allee 987', 'street'),
    ('Lobaugasse 25, 1210 Wien', 'none'),
    ('Lobaugasse 25, Hausfeldstraße 116', 'none'),
    ('1220 Wien,\xa0Lobaugasse 25/2/13', 'exact'),
    ('Hausfeldstrasse 116', 'exact'),
    ('Hausfeldstr. 116', 'exact'),
    (None, 'none'),
])
def test_refresh_rechecks_the_ad_instead_of_trusting_old_exact_pins(address, expected):
    listing = dict(address=address, bezirk='1220', coordinate_source='exact',
                   coordinates={'lat': 48.21, 'lon': 16.37}, coordinate_precision_m=777)
    result = geocode_listing(listing)
    assert result['coordinate_source'] == expected
    assert result['coordinate_precision_m'] == (10 if expected == 'exact' else None)
    assert result['coordinate_precision_basis'] == ('source_estimate' if expected == 'exact' else None)
    assert result['coordinates'] != {'lat': 48.21, 'lon': 16.37}
    assert (result['coordinates'] is None) == (expected == 'none')


def test_shared_complex_uses_the_city_access_point():
    listing = geocode_listing({'address': 'Hausfeldstraße 116, 1220 Wien', 'bezirk': '1220'})
    assert listing['coordinates'] == {'lat': 48.24214, 'lon': 16.492445}
    assert geocode_listing(listing.copy()) == listing


def test_explicit_project_headline_requires_same_street_and_unambiguous_number():
    ad = dict(bezirk='1220', address='Lange Allee, 1220 Wien')
    row = geocode_listing(dict(ad, title='Lange Allee 6A - Eigentum in 1220 Wien'))
    assert row['coordinate_source'] == 'exact'
    assert row['coordinates'] == {'lat': 48.227042, 'lon': 16.442549}
    for title in ('Lange Allee 6A+7', 'Lange Allee 6 min zur U-Bahn', 'Lange Allee 6A, 1210 Wien'):
        assert geocode_listing(dict(ad, title=title))['coordinate_source'] == 'street'
    ad.update(address='Lange Allee 6A', title='Lobaugasse 25 - Neubau')
    assert geocode_listing(ad)['coordinate_source'] == 'street'


def test_willhaben_prefers_advertised_street_over_contact_fields():
    from Application.scraping.willhaben_scraper import WillhabenScraper
    from bs4 import BeautifulSoup
    from Domain.location import Coordinates

    scraper = object.__new__(WillhabenScraper)
    soup = BeautifulSoup('''<script id="__NEXT_DATA__" type="application/json">
    {"props":{"pageProps":{"advertDetails":{"attributes":{"attribute":[
      {"name":"LOCATION/ADDRESS_2","values":["Lange Allee"]},
      {"name":"CONTACT/ADDRESS_STREET","values":["Schottengasse 1"]}
    ]}}}}}</script><div class="address">Schottengasse 1, 1010 Wien</div>
    <div data-testid="contact-box-price-box">450.000 €</div>''', 'html.parser')
    assert scraper.extract_address(soup) == 'Lange Allee'
    assert scraper.extract_price(soup) == 450000
    assert scraper._ensure_serializable(Coordinates(48.2, 16.4)) == {'lat': 48.2, 'lon': 16.4}


@pytest.mark.parametrize('amount, expected', [
    ('999.000', 999000), ('1.234,56', 1234.56), ('1,234.56', 1234.56),
    ('450\u202f000,00', 450000), ('1 290 000', 1290000), ('1.2.3', None),
])
def test_willhaben_money_formats(amount, expected):
    from Application.scraping.willhaben_scraper import WillhabenScraper
    from bs4 import BeautifulSoup

    scraper = object.__new__(WillhabenScraper)
    assert scraper.extract_price(amount) == expected
    soup = BeautifulSoup(f'<div class="price-box">Kaufpreis € {amount}</div>', 'html.parser')
    assert scraper.extract_price(soup) == expected


@pytest.mark.parametrize('price_box, expected', [
    ('€ 785,50 Gesamtmiete', 785.50),
    ('€ 1.080,50 Gesamtmiete (inkl. MwSt.)', 1080.50),
    ('Gesamtmiete € 1.190', 1190),
    ('900 €', 900),
    ('€ 750 / Monat', 750),
    ('Miete auf Anfrage', None),
    ('Miete € 750 Kaution € 2.250', 750),
    ('Miete: 750 € pro Monat, Kaution: 2.250 €', 750),
    ('€ 785,50 Gesamtmiete inkl. Betriebskosten', 785.50),
    ('Kaution: € 2.250 Gesamtmiete: 750,50 € Ablöse: € 19.000', 750.50),
    ('Gesamtmiete € 750 inkl. Betriebskosten, Heizung, Warmwasser, Lift, '
     'Gemeinschaftsgarten und Nutzung der gemeinschaftlichen Waschküche', 750),
    ('Miete € 750 Miete € 950', None),
    ('€ 750 € 2.250', None),
    ('Kaution € 2.250 Miete auf Anfrage', None),
    ('Garage € 50', None),
    ('Ablöse € 19.000', None),
])
def test_willhaben_rental_feed_does_not_use_transfer_fees_as_rent(price_box, expected):
    from types import SimpleNamespace
    from Application.scraping.willhaben_scraper import WillhabenScraper

    url = 'https://www.willhaben.at/iad/immobilien/d/mietwohnungen/wien/wohnung-123/'
    body = (f'<meta charset="utf-8"><h1>Genossenschaftswohnung</h1>'
            f'<div data-testid="contact-box-price-box">{price_box}</div>'
            '<p>Nachmieter gesucht, Ablöse € 19.000</p>')
    scraper = object.__new__(WillhabenScraper)
    scraper._fetch_with_retry = lambda _: SimpleNamespace(status_code=200, url=url, content=body.encode())
    listing = scraper.scrape_single_listing(url)
    assert listing is not None
    assert listing.price_total == expected
    assert listing.monthly_rent_eur == expected


def test_generic_price_box_requires_a_rent_label():
    from Application.scraping.willhaben_scraper import WillhabenScraper
    from bs4 import BeautifulSoup

    def rent(text):
        return WillhabenScraper.extract_monthly_rent(
            BeautifulSoup(f'<div class="price-box">{text}</div>', 'html.parser'))

    assert rent('€ 50') is None
    assert rent('€ 50 / Monat') is None
    assert rent('€ 180 Gesamtmiete') == 180


def test_willhaben_recovers_advertised_address_without_using_agent_or_nearby_places():
    from Application.scraping.willhaben_scraper import WillhabenScraper
    from bs4 import BeautifulSoup

    scraper = object.__new__(WillhabenScraper)
    contact = '<div class="address-line">Schottengasse 1, 1010 Wien</div><p>Near Lange Allee 6A</p>'
    soup = BeautifulSoup(contact, 'html.parser')
    assert scraper.extract_address(soup) is None
    assert scraper.extract_bezirk(soup) is None
    soup = BeautifulSoup(contact + '<div data-testid="object-location-address"></div>'
                         '<div class="object-location">Lobaugasse 25, 1220 Wien</div>', 'html.parser')
    assert scraper.extract_address(soup) == 'Lobaugasse 25, 1220 Wien'
    assert scraper.extract_bezirk(soup) == '1220'


@pytest.mark.parametrize('content', [
    '<div class="property-address">Lobaugasse 25, 1220 Wien</div>',
    '<p><b>Objektadresse:</b> Lobaugasse 25, 1220 Wien</p>',
    '<p>Adresse der Immobilie: Lobaugasse 25, 1220 Wien</p>',
])
def test_willhaben_recovers_property_address_from_page_text(content):
    from Application.scraping.willhaben_scraper import WillhabenScraper
    from bs4 import BeautifulSoup

    scraper = object.__new__(WillhabenScraper)
    soup = BeautifulSoup('<p>Kontakt: Schottengasse 1, 1010 Wien</p>' + content, 'html.parser')
    assert scraper.extract_address(soup) == 'Lobaugasse 25, 1220 Wien'
    assert scraper.extract_bezirk(soup) == '1220'


def test_willhaben_does_not_guess_between_two_advertised_entrances():
    from Application.scraping.willhaben_scraper import WillhabenScraper
    from bs4 import BeautifulSoup

    scraper = object.__new__(WillhabenScraper)
    soup = BeautifulSoup('<p>Objektadresse: Schottengasse 1, 1010 Wien</p>'
                         '<p>Objektadresse: Lobaugasse 25, 1220 Wien</p>', 'html.parser')
    assert scraper.extract_address(soup) is None
    assert scraper.extract_bezirk(soup) is None


def test_willhaben_structured_address_without_html_postcode(monkeypatch):
    from Application.scraping.willhaben_scraper import WillhabenScraper
    from bs4 import BeautifulSoup
    from types import SimpleNamespace

    scraper = object.__new__(WillhabenScraper)
    soup = BeautifulSoup('''<script id="__NEXT_DATA__" type="application/json">
    {"props":{"pageProps":{"advertDetails":{"attributes":{"attribute":[
      {"name":"LOCATION/ADDRESS_2","values":["Lobaugasse 25"]},
      {"name":"LOCATION/ADDRESS_1","values":["1220 Wien, Donaustadt"]},
      {"name":"CONTACT/POSTCODE","values":["1010"]}
    ]}}}}}</script><h1>Wohnung in Wien</h1><div class="price-box">€ 300.000</div>''', 'html.parser')
    assert scraper.extract_bezirk(soup) == '1220'
    assert scraper.extract_address(soup) == 'Lobaugasse 25'

    # Exercise the actual scrape. A string ADDRESS_2 used to be read as a
    # nested object when the visible postcode was missing, dropping the ad.
    url = 'https://www.willhaben.at/iad/immobilien/d/flat'
    response = SimpleNamespace(status_code=200, url=url, content=str(soup).encode())
    monkeypatch.setattr(scraper, '_fetch_with_retry', lambda _: response)
    listing = scraper.scrape_single_listing(url)
    assert listing is not None
    assert (listing.bezirk, listing.address) == ('1220', 'Lobaugasse 25')


@pytest.mark.parametrize('pin, address', [
    (None, 'Augasse 17, 1090 Wien'),
    ('48.232469,16.356845', 'Augasse 17, 1090 Wien'),
    ('48.227469,16.356845', 'Wien, 09. Bezirk, Alsergrund'),
])
def test_willhaben_reads_the_door_from_the_ad_body_not_from_the_agent(monkeypatch, pin, address):
    from Application.scraping.willhaben_scraper import WillhabenScraper
    from types import SimpleNamespace

    # The stored description is only the headline. The body is a separate attribute.
    fields = {'LOCATION/ADDRESS_2': 'Wien, 09. Bezirk, Alsergrund', 'LOCATION/POSTCODE': '1090',
              'DESCRIPTION': 'Mitten im 9. Bezirk entsteht in der <b>Augasse 17</b> ein Neubau.<br>Ruhig und hell.',
              'GENERAL_TEXT_ADVERT/Lage': '<ul><li>Region: Alsergrund</li></ul>',
              'CONTACT/ADDRESS_STREET': 'Nußdorfer Straße 33', 'COORDINATES': pin}
    advert = {'description': 'Wohnen im Herzen von Alsergrund', 'attributes': {'attribute': [
        {'name': name, 'values': [value]} for name, value in fields.items() if value]}}
    page = ('<script id="__NEXT_DATA__" type="application/json">'
            + json.dumps({'props': {'pageProps': {'advertDetails': advert}}})
            + '</script><h1>Wohnen im Herzen von Alsergrund</h1><div class="price-box">€ 300.000</div>')
    url = 'https://www.willhaben.at/iad/immobilien/d/flat'
    scraper = object.__new__(WillhabenScraper)
    monkeypatch.setattr(scraper, '_fetch_with_retry',
                        lambda _: SimpleNamespace(status_code=200, url=url, content=page.encode()))
    listing = scraper.scrape_single_listing(url)
    assert (listing.bezirk, listing.address) == ('1090', address)


# Both import and dashboard reads must resolve the same public entrance.
_cases = Path(__file__).resolve().parents[2] / 'dashboard/tests/vienna-addresses.json'


@pytest.mark.parametrize('ad', json.loads(_cases.read_text(encoding='utf-8')))
def test_vienna_locations_match_dashboard(ad):
    result = geocode_listing(dict(ad))
    assert result['coordinate_source'] == ('exact' if 'label' in ad else 'street' if 'street' in ad else 'none')
    if 'point' in ad:
        lat, lon = ad['point']
        assert result['coordinates'] == pytest.approx({'lat': lat, 'lon': lon}, abs=1e-8)
