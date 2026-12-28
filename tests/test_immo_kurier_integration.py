#!/usr/bin/env python3
"""
Integration tests for Immo Kurier scraper
"""

import sys
import os
import unittest
from unittest.mock import MagicMock, Mock, patch
from dataclasses import asdict
import pytest
import requests
from bs4 import BeautifulSoup
from Project.Application.scraping.immo_kurier_scraper import ImmoKurierScraper

# Add parent directory to path for imports
sys.path.append(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))


def make_scraper():
    """A scraper with a fake database: no configured one may be touched."""
    mongo = MagicMock()
    mongo.recently_scraped_urls.return_value = set()
    mongo.recently_scraped.return_value = False
    with patch('Project.Application.scraping.immo_kurier_scraper.MongoDBHandler', return_value=mongo):
        return ImmoKurierScraper()


def soup(html):
    return BeautifulSoup(html, 'html.parser')


class TestImmoKurierIntegration(unittest.TestCase):
    def setUp(self):
        """Set up test environment"""
        self.scraper = make_scraper()
        
        # Sample HTML for testing
        self.sample_search_html = """
        <html>
            <body>
                <a href="/immobilien/test-listing-1" data-href="/immobilien/test-listing-1?params">
                    Test Listing 1
                </a>
                <a href="/immobilien/test-listing-2" data-href="/immobilien/test-listing-2?params">
                    Test Listing 2
                </a>
                <a href="/other-link">Other Link</a>
            </body>
        </html>
        """
        
        self.sample_listing_html = """
        <html>
            <head>
                <meta property="og:image" content="https://example.com/image.jpg">
            </head>
            <body>
                <h1>Beautiful 3-Room Apartment in Vienna</h1>
                <div class="card-text mb-2">
                    <svg class="cmicon-map-marker"></svg> 
                    Hauptstraße 123, 1010 Wien
                </div>
                <div class="d-flex fs-3">
                    <div class="pe-2 fw-bold">€ 450.000,00</div>
                    <div class="px-2 border-start">3 Zi.</div>
                    <div class="px-2 border-start">85,5 m²</div>
                </div>
            </body>
        </html>
        """

    def test_extract_listing_urls(self):
        """Test URL extraction from search results"""
        urls = self.scraper.extract_listing_urls(soup(self.sample_search_html))
        
        expected_urls = [
            "https://immo.kurier.at/immobilien/test-listing-1",
            "https://immo.kurier.at/immobilien/test-listing-2"
        ]
        
        self.assertEqual(len(urls), 2)
        self.assertEqual(urls, expected_urls)

    @patch('requests.Session.get')
    def test_scrape_single_listing(self, mock_get):
        """Test single listing scraping"""
        # Mock the HTTP response
        mock_response = Mock()
        mock_response.content = self.sample_listing_html.encode('utf-8')
        mock_response.url = "https://immo.kurier.at/immobilien/test"
        mock_response.status_code = 200
        mock_response.raise_for_status.return_value = None
        mock_get.return_value = mock_response
        
        result = self.scraper.scrape_single_listing("https://immo.kurier.at/immobilien/test")
        result_dict = asdict(result)
        
        self.assertIsNotNone(result)
        self.assertEqual(result_dict['title'], "Beautiful 3-Room Apartment in Vienna")
        self.assertEqual(result_dict['price_total'], 450000.0)
        self.assertEqual(result_dict['rooms'], 3.0)
        self.assertEqual(result_dict['area_m2'], 85.5)
        # The address extraction might include additional text, so we check if it contains the expected parts
        self.assertIn("Hauptstraße 123", result_dict['address'])
        self.assertIn("1010 Wien", result_dict['address'])
        self.assertEqual(result_dict['bezirk'], "1010")
        self.assertEqual(result_dict['image_url'], "https://example.com/image.jpg")

    @patch('Application.scraping.purchase_scan.smart_sleep')
    @patch('requests.Session.get')
    def test_scrape_search_results(self, mock_get, _sleep):
        """Test scraping multiple search result pages"""
        # Mock responses for search page and listing pages
        mock_search_response = Mock()
        mock_search_response.status_code = 200
        mock_search_response.content = self.sample_search_html.encode('utf-8')
        
        mock_listing_response = Mock()
        mock_listing_response.status_code = 200
        mock_listing_response.content = self.sample_listing_html.encode('utf-8')
        mock_listing_response.raise_for_status.return_value = None
        
        # Configure mock to return different responses
        def mock_get_side_effect(url, *args, **kwargs):
            mock_listing_response.url = url
            if 'suche' in url:
                return mock_search_response
            else:
                return mock_listing_response
        
        mock_get.side_effect = mock_get_side_effect
        
        results = self.scraper.scrape_search_results("https://immo.kurier.at/suche", max_pages=1)
        self.assertEqual(len(results), 2)

    def test_error_handling(self):
        """A page without listing links yields none."""
        self.assertEqual(self.scraper.extract_listing_urls(soup("invalid html")), [])

    def test_data_validation(self):
        """Test data validation and cleaning"""
        # Test price parsing with different formats
        test_cases = [
            ("€ 100.000,00", 100000.0),
            ("€ 50,500.00", 50500.0),
            ("€ 1.250.000,50", 1250000.5),
        ]
        
        for price_text, expected in test_cases:
            with patch('requests.Session.get') as mock_get:
                mock_response = Mock()
                mock_response.content = f"""
                <html>
                    <body>
                        <h1>Wohnung</h1>
                        <div class="price">{price_text}</div>
                    </body>
                </html>
                """.encode('utf-8')
                mock_response.url = "https://immo.kurier.at/immobilien/test"
                mock_response.status_code = 200
                mock_response.raise_for_status.return_value = None
                mock_get.return_value = mock_response
                
                result = self.scraper.scrape_single_listing("https://immo.kurier.at/immobilien/test")
                self.assertEqual(result.price_total, expected)

    @patch('requests.Session.get')
    def test_address_extraction(self, mock_get):
        """The labelled property address, with its district."""
        mock_get.return_value.content = """<html><body><h1>Wohnung</h1><div class="property-address">
            Teststraße 1, 1020 Wien
        </div></body></html>""".encode('utf-8')
        mock_get.return_value.url = "https://immo.kurier.at/immobilien/test"
        mock_get.return_value.status_code = 200

        result = self.scraper.scrape_single_listing("https://immo.kurier.at/immobilien/test")

        self.assertEqual((result.address, result.bezirk), ("Teststraße 1, 1020 Wien", "1020"))


def test_extract_price_formats():
    scraper = make_scraper()
    test_cases = [
        ("€450.000", 450000.0),
        ("450.000 €", 450000.0),
        ("450000", 450000.0),
        ("450,000", 450000.0),
        ("€ 450.000,00", 450000.0),
        ("450k", 450000.0),
        ("1.2M", 1200000.0),
        ("", None),
        ("Preis auf Anfrage", None)
    ]
    for price_text, expected in test_cases:
        result = scraper.extract_price(soup(f'<div class="price">{price_text}</div>'))
        assert result == expected, f"Expected {expected} for '{price_text}', got {result}"


@pytest.mark.smoke
def test_real_immo_kurier_listing_extraction():
    test_url = "https://immo.kurier.at/suche?l=Wien&r=0km&_multiselect_r=0km&a=at.wien&t=all%3Asale%3Aliving&pf=&pt=&rf=&rt=&sf=&st="
    try:
        requests.get(test_url, headers={'User-Agent': 'Mozilla/5.0'}, timeout=15).raise_for_status()
    except requests.RequestException as e:
        pytest.skip(f"Immo Kurier unreachable: {e}")

    listings = make_scraper().scrape_search_results(test_url, max_pages=1)

    assert listings, "Failed to extract listings"
    for field in ('price_total', 'area_m2', 'rooms', 'address'):
        assert getattr(listings[0], field) is not None, f"Missing {field}: {listings[0]}"


if __name__ == '__main__':
    unittest.main() 