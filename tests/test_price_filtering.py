"""'Preis auf Anfrage' is no price, and homes outside the criteria are rejected."""
import os
import sys
from unittest.mock import patch

from bs4 import BeautifulSoup
sys.path.insert(0, os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), 'Project'))

from Application.scraping.immo_kurier_scraper import ImmoKurierScraper
from Domain.listing import Listing
from Domain.sources import Source


def test_price_filtering():
    with patch('Application.scraping.immo_kurier_scraper.MongoDBHandler'):
        scraper = ImmoKurierScraper(config={'criteria': {'rooms_min': 3, 'year_built_min': 1970}})

    for text, expected in (
        ("€599.000,00", 599000.0),
        ("599.000 EUR", 599000.0),
        ("Kaufpreis: 450.000", 450000.0),
        ("Preis: 350.000€", 350000.0),
        ("Preis auf Anfrage", None),
        ("Kaufpreis auf Anfrage", None),
        ("€ auf Anfrage", None),
        ("Preis: Auf Anfrage", None),
        ("Kaufpreis: auf anfrage", None),
        ("Preis: ANFRAGE", None),
    ):
        price = scraper.extract_price(BeautifulSoup(f'<div class="price">{text}</div>', 'html.parser'))
        assert price == expected, text

    for rooms, year, accepted in ((2.0, 1990, False), (3.0, 1960, False), (3.0, 1990, True)):
        listing = Listing(url="https://test.com", source=Source.IMMO_KURIER, price_total=500000, area_m2=80,
                          rooms=rooms, bezirk="1010", year_built=year)
        assert scraper.meets_criteria(listing) is accepted, (rooms, year)
