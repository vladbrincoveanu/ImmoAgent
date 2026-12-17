"""Keep heating-demand classes independent from other energy certificate columns."""
import json
import os
import sys
from unittest.mock import Mock, patch

import pytest
from bs4 import BeautifulSoup

sys.path.insert(0, os.path.join(os.path.dirname(__file__), '..'))
from Application.scraping.derstandard_scraper import DerStandardScraper
from Application.scraping.energy_certificate import advertised_energy
from Application.scraping.immo_kurier_scraper import ImmoKurierScraper
from Application.scraping.willhaben_scraper import WillhabenScraper
from Domain.listing import Listing
from Domain.sources import Source


def willhaben_data(**values):
    return {'id': '12345', 'attributes': {'attribute': [
        {'name': name, 'values': entries} for name, entries in values.items()
    ]}}


def test_willhaben_prefers_explicit_hwb_over_earlier_eeb_and_fgee_classes():
    advert = willhaben_data(ENERGY_EEB_CLASS=['A'], ENERGY_FGEE_CLASS=['A+'],
                            ENERGY_HWB_CLASS=['B'], ENERGY_HWB=['29'])
    data = json.dumps({'props': {'pageProps': {'advertDetails': advert}}})
    url = 'https://www.willhaben.at/iad/immobilien/d/eigentumswohnung/wien/wien-1110-simmering/wohnung-12345/'
    page = f'<h1>Wohnung</h1><p>EEB Energieklasse A</p><script id="__NEXT_DATA__">{data}</script>'
    scraper = object.__new__(WillhabenScraper)
    scraper._fetch_with_retry = Mock(return_value=Mock(status_code=200, url=url, content=page.encode()))
    with patch('Application.scraping.willhaben_scraper.advertised_energy', wraps=advertised_energy) as parse:
        row = scraper.scrape_single_listing(url)
    parse.assert_called_once()
    assert (row.energy_class, row.hwb_value, row.hwb_class_verified) == ('B', 29, True)


def test_dibeo_reads_heating_rows_separately():
    url = 'https://www.dibeo.at/expose/12345'
    page = """<meta charset="utf-8"><h1>Wohnung</h1>
              <script type="application/ld+json">{"@type":"Product","name":"Wohnung"}</script>
              <div class="attribute-value heating-row"><span>fgEE Klasse</span>A+</div>
              <div class="attribute-value heating-row"><span>HWB Klasse</span>A</div>
              <div class="attribute-value heating-row"><span>HWB-Wert</span>20,9</div>
              <div class="attribute-value heating-row"><span>fgEE Wert</span>0,57</div>"""
    scraper = object.__new__(ImmoKurierScraper)
    scraper.headers = {}
    scraper.session = Mock()
    scraper.session.get.return_value = Mock(status_code=200, url=url, content=page.encode())
    row = scraper.scrape_single_listing(url)
    assert (row.energy_class, row.hwb_value, row.fgee_value, row.hwb_class_verified) == ('A', 20.9, 0.57, True)


def test_willhaben_explicit_dom_fallback_preserves_plus_and_rejects_conflict():
    soup = BeautifulSoup("""
      <div><span data-testid="energy-pass-attribute-label-1">HWB Energieklasse:</span>A++</div>
      <div><span data-testid="energy-pass-attribute-label-2">HWB (kWh/m²/Jahr):</span>9,1</div>
    """, 'html.parser')
    assert advertised_energy(soup) == ('A++', 9.1, None)
    assert advertised_energy(soup, willhaben_data(ENERGY_HWB_CLASS=['B'])).energy_class is None


def test_legacy_numeric_labels_preserved_without_inventing_a_class():
    soup = BeautifulSoup('<p>Heizwärmebedarf: 45.2 kWh/m²/a</p><p>fGEE: 0,9</p>', 'html.parser')
    assert advertised_energy(soup, {'attributes': []}) == (None, 45.2, 0.9)


def test_hwb_units_and_lowercase_grade_are_accepted_but_conflicting_numbers_are_not():
    soup = BeautifulSoup('<div class="attribute-value heating-row">HWB-Wert 9,5 kWh/m²/a</div>', 'html.parser')
    advert = willhaben_data(ENERGY_HWB_CLASS=['a++'], ENERGY_HWB=['9.5 kWh/m²/a'])
    assert advertised_energy(soup, advert) == ('A++', 9.5, None)
    assert advertised_energy(soup, willhaben_data(ENERGY_HWB_CLASS=['B'], ENERGY_HWB=['45.2'])).energy_class is None


@pytest.mark.parametrize('fields', [
    {'ENERGY_FGEE_CLASS': ['A'], 'ENERGY_HWB': ['12']},
    {'ENERGY_HWB_CLASS': ['A+++']},
    {'ENERGY_HWB_CLASS': ['A+', 'B']},
    {'ENERGY_HWB_CLASS': ['B'], 'ENERGY_HWB': ['38', '130']},
    {'ENERGY_HWB_CLASS': ['B'], 'ENERGY_HWB': ['?']},
])
def test_unknown_or_conflicting_evidence_does_not_infer_a_grade(fields):
    soup = BeautifulSoup('<p>Bauklasse A. EEB Energieklasse B. fGEE Klasse A+</p>', 'html.parser')
    assert advertised_energy(soup, willhaben_data(**fields)).energy_class is None


def test_derstandard_metadata_does_not_replace_hwb_with_fgee():
    scraper = object.__new__(DerStandardScraper)
    row = Listing(url='https://example.invalid/', source=Source.DERSTANDARD)
    soup = BeautifulSoup("""
      <dl class="sc-metadata">
        <div class="sc-metadata-item"><dt class="sc-metadata-label">Heizwärmebedarf (HWB) Klasse</dt>
          <dd class="sc-metadata-value">A++</dd></div>
        <div class="sc-metadata-item"><dt class="sc-metadata-label">Gesamtenergieeffizienz-Faktor</dt>
          <dd class="sc-metadata-value"><span class="sc-badge">B</span></dd></div>
      </dl>""", 'html.parser')
    scraper.extract_metadata_details(soup, row)
    assert (row.energy_class, row.hwb_class_verified) == ('A++', True)
