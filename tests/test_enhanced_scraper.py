"""Operating costs and the total monthly cost on a Willhaben page."""
from unittest.mock import MagicMock

from bs4 import BeautifulSoup

from Project.Application.scraping.willhaben_scraper import WillhabenScraper


def test_enhanced_features():
    soup = BeautifulSoup("""
        <h3>Nebenkosten</h3>
        <p>Betriebskosten: € 120,00 monatlich</p>
        <p>Heizkosten: € 45,00 monatlich</p>
        <p>Gesamt Betriebskosten: € 165,00</p>
    """, 'html.parser')
    scraper = WillhabenScraper(config={'criteria': {}}, mongo=MagicMock())

    rate = scraper.calculate_manual_monthly_rate(380000, 100000, soup)
    betriebskosten = scraper.extract_betriebskosten(soup)

    assert betriebskosten == 120.0
    assert rate > 0
    assert scraper.calculate_total_monthly_cost(rate, betriebskosten) == round(rate + 120, 2)
