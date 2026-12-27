"""Operating costs on a Willhaben page."""
from unittest.mock import MagicMock

from bs4 import BeautifulSoup

from Project.Application.scraping.willhaben_scraper import WillhabenScraper


def test_operating_costs_leave_out_heating():
    soup = BeautifulSoup("""
        <h3>Nebenkosten</h3>
        <p>Betriebskosten: € 120,00 monatlich</p>
        <p>Heizkosten: € 45,00 monatlich</p>
        <p>Gesamt Betriebskosten: € 165,00</p>
    """, 'html.parser')
    scraper = WillhabenScraper(config={'criteria': {}}, mongo=MagicMock())

    assert scraper.extract_betriebskosten(soup) == 120.0
