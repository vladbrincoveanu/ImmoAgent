"""Regression tests for the current Dibeo-backed ImmoKurier feed."""

import os
import sys

from bs4 import BeautifulSoup

sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "..")))

from Application.scraping.immo_kurier_scraper import ImmoKurierScraper  # noqa: E402


SEARCH_HTML = """
<html><body>
  <a href="/expose/2262075">Apartment</a>
  <a data-href="https://www.dibeo.at/expose/2262076">Apartment 2</a>
  <a href="https://offsite.invalid/expose/123">Advertisement</a>
  <a href="//www.dibeo.at.invalid/immobilien/123">Another origin</a>
  <a href="https://[bad">Malformed</a>
  <a href="/assets/logo.svg">Logo</a>
</body></html>
"""


DETAIL_HTML = """
<html lang="de-AT">
  <head>
    <script type="application/ld+json">
      {"@type":"Product","name":"Fixture apartment",
       "image":"https://asset.dibeo.at/fixture/main.webp",
       "offers":{"@type":"Offer","price":100000,"priceCurrency":"EUR"}}
    </script>
    <script type="application/ld+json">
      {"@type":"PostalAddress","addressLocality":"Wien, AUT",
       "postalCode":"1220","streetAddress":null}
    </script>
  </head>
  <body>
    <h1>Fixture apartment</h1>
    <h2>1220 Wien</h2>
    <h3 class="article-params stylized">
      <span class="param">63 m<sup>2</sup></span>
      <span class="param">3 Zimmer</span>
    </h3>
  </body>
</html>
"""


def _scraper_without_network() -> ImmoKurierScraper:
    return object.__new__(ImmoKurierScraper)


def test_extracts_dibeo_expose_urls():
    scraper = _scraper_without_network()

    urls = scraper.extract_listing_urls(BeautifulSoup(SEARCH_HTML, "html.parser"))

    assert urls == [
        "https://www.dibeo.at/expose/2262075",
        "https://www.dibeo.at/expose/2262076",
    ]


def test_extracts_purchase_price_from_dibeo_json_ld():
    scraper = _scraper_without_network()
    soup = BeautifulSoup(DETAIL_HTML, "html.parser")

    assert scraper.extract_price(soup) == 100000


def test_extracts_dibeo_area_and_vienna_postal_address():
    scraper = _scraper_without_network()
    soup = BeautifulSoup(DETAIL_HTML, "html.parser")

    assert scraper.extract_area(soup) == 63
    assert scraper.extract_bezirk(soup) == "1220"
    assert scraper.extract_address(soup) == "1220 Wien"


def test_related_ad_and_agent_addresses_do_not_override_the_advertised_postcode():
    scraper = object.__new__(ImmoKurierScraper)
    soup = BeautifulSoup(DETAIL_HTML.replace('<body>', '''<body>
        <div class="featured-listings__item__address">Schottengasse 1, 1010 Wien</div>
        <div class="address">Lange Allee 6A, 1220 Wien</div>'''), 'html.parser')
    assert scraper.extract_address(soup) == '1220 Wien'
    assert scraper.extract_bezirk(soup) == '1220'


def test_broker_schema_is_not_the_property():
    scraper = object.__new__(ImmoKurierScraper)
    soup = BeautifulSoup('''<script type="application/ld+json">
          {"@type":"RealEstateAgent","address":{"postalCode":"1010",
            "streetAddress":"Schottengasse 1","addressLocality":"Wien"}}
          </script><p class="property-address">Lange Allee, 1220 Wien</p>''', 'html.parser')
    assert scraper.extract_address(soup) == 'Lange Allee, 1220 Wien'
    assert scraper.extract_bezirk(soup) == '1220'


def test_complete_postcode_metadata_only_with_unambiguous_property_address():
    scraper = _scraper_without_network()
    block = '<div class="property-address">Hausfeldstraße 116, 1220 Wien</div>'
    metadata = DETAIL_HTML.replace('"streetAddress":null', '"streetAddress":"Hausfeldstraße 116"')
    same_door = metadata.replace('<body>', '<body>' + block.replace(',', ''))
    assert scraper.extract_address(BeautifulSoup(same_door, 'html.parser')) == 'Hausfeldstraße 116, 1220 Wien'
    for extra, expected in [
        (block, 'Hausfeldstraße 116, 1220 Wien'),
        (block.replace('1220', '1010'), '1220 Wien'),
        (block + block.replace('116', '118'), '1220 Wien'),
        (block.replace('property-address', 'contact'), '1220 Wien'),
    ]:
        soup = BeautifulSoup(DETAIL_HTML.replace('<body>', '<body>' + extra), 'html.parser')
        assert scraper.extract_address(soup) == expected


def test_reads_dibeo_net_operating_costs_as_the_gross_monthly_charge():
    scraper = _scraper_without_network()

    def page(rows):
        return BeautifulSoup(''.join(
            f'<div class="attribute-value"><span>{label}</span><span class="no-wrap">{value}</span></div>'
            for label, value in rows), "html.parser")

    # Residential operating costs carry 10% VAT: Willhaben prints €119.52 for the same flat.
    assert scraper.extract_betriebskosten(page([('Kaufpreis', '€ 175.000'), ('Betriebskosten (netto)', '€ 108,65')])) == 119.52
    assert scraper.extract_betriebskosten(page([('Betriebskosten (netto)', '€ 1.240,00')])) == 1364
    assert scraper.extract_betriebskosten(page([('Kaufpreis', '€ 175.000'), ('Heizkosten (netto)', '€ 150,00')])) is None
    assert scraper.extract_betriebskosten(page([('Betriebskosten (netto)', 'auf Anfrage')])) is None
