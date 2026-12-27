#!/usr/bin/env python3
"""
Comprehensive Integration Test for Real Estate Scrapers
Real data extraction (live, smoke), Telegram formatting and the unified schema.
Every scraper gets a fake MongoDB: nothing here may touch a configured database.
"""

import sys, os
sys.path.insert(0, os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), 'Project'))

import time
import unittest
from typing import Dict, Any
from unittest.mock import Mock, patch, MagicMock

import pytest
import requests

from Application.scraping.willhaben_scraper import WillhabenScraper
from Application.scraping.immo_kurier_scraper import ImmoKurierScraper
from Application.scraping.derstandard_scraper import DerStandardScraper
from Integration.telegram_bot import TelegramBot
from Application.analyzer import StructuredAnalyzer
from Application.helpers.utils import load_config


def require_site(url):
    try:
        requests.get(url, headers={'User-Agent': 'Mozilla/5.0'}, timeout=15).raise_for_status()
    except requests.RequestException as e:
        pytest.skip(f"{url} unreachable: {e}")


class TestComprehensiveIntegration(unittest.TestCase):
    def setUp(self):
        """Set up test environment"""
        self.config = load_config()
        if not self.config:
            self.skipTest("No configuration found")

        mongo = MagicMock()
        mongo.recently_scraped_urls.return_value = set()
        mongo.recently_scraped.return_value = False
        mongo.source_meta_collection.find_one_and_update.return_value = {'wait_ms': 0}
        self.willhaben_scraper = WillhabenScraper(config=self.config, mongo=mongo)
        with patch('Application.scraping.immo_kurier_scraper.MongoDBHandler', return_value=mongo):
            self.immo_kurier_scraper = ImmoKurierScraper()
        self.derstandard_scraper = DerStandardScraper(use_selenium=False, mongo=mongo)

        self.telegram_bot = TelegramBot(bot_token='test_token', chat_id='test_chat_id')

    @pytest.mark.smoke
    def test_real_willhaben_extraction(self):
        """Test real Willhaben listing extraction with data validation"""
        url = "https://www.willhaben.at/iad/immobilien/d/eigentumswohnung/wien/wien-1190-doebling/perfekt-aufgeteilte-altbauwohnung-naehe-hohe-warte-1076664583/"
        require_site(url)

        listing = self.willhaben_scraper.scrape_single_listing(url)

        self.assertIsNotNone(listing)
        for field in ('url', 'price_total', 'area_m2', 'rooms', 'bezirk', 'address'):
            self.assertIsNotNone(getattr(listing, field), field)
        for field in ('price_total', 'area_m2', 'rooms'):
            self.assertIsInstance(getattr(listing, field), (int, float), field)
        self.assertIsInstance(listing.bezirk, str)
        self.assertTrue(10000 <= listing.price_total <= 10000000, listing.price_total)
        self.assertTrue(20 <= listing.area_m2 <= 500, listing.area_m2)

    def assert_first_result_is_plausible(self, scraper, url):
        require_site(url)

        listings = scraper.scrape_search_results(url, max_pages=1)

        self.assertTrue(listings)
        listing = listings[0]
        self.assertTrue(listing.url)
        self.assertIsNotNone(listing.price_total)
        self.assertTrue(10000 <= listing.price_total <= 10000000, listing.price_total)
        if listing.area_m2 is not None:
            self.assertGreater(listing.area_m2, 0)

    @pytest.mark.smoke
    def test_real_immo_kurier_extraction(self):
        """Test real Immo Kurier listing extraction with data validation"""
        self.assert_first_result_is_plausible(
            self.immo_kurier_scraper,
            "https://immo.kurier.at/suche?l=Wien&r=0km&_multiselect_r=0km&a=at.wien&t=all%3Asale%3Aliving&pf=&pt=&rf=&rt=&sf=&st=")

    @pytest.mark.smoke
    def test_real_derstandard_extraction(self):
        """Test real derStandard listing extraction with data validation"""
        self.assert_first_result_is_plausible(
            self.derstandard_scraper,
            "https://immobilien.derstandard.at/suche/wien/kaufen-wohnung?roomCountFrom=3")

    def test_telegram_message_formatting(self):
        """Test Telegram message formatting with real data"""
        test_listing = self.create_test_listing_data("willhaben")

        message = self.telegram_bot._format_property_message(test_listing)

        for element in ('🏠', '💰', '📍', '📐', '🛏️', '🚇 Subway: 8 min', '🏫 School: 12 min', '€450,000', '85.0m²', '3 Rooms', '1070 Wien'):
            self.assertIn(element, message)
        # The link line is opt-in (include_url).
        self.assertNotIn(test_listing['url'], message)
        self.assertIn(f"🔗 <a href='{test_listing['url']}'>",
                      self.telegram_bot._format_property_message(test_listing, include_url=True))

        incomplete = self.telegram_bot._format_property_message({
            'url': 'https://example.com', 'address': 'Test Address', 'price_total': 300000,
            'bezirk': '1010', 'area_m2': 70, 'rooms': 3, 'year_built': None, 'condition': None,
            'energy_class': None, 'ubahn_walk_minutes': None, 'school_walk_minutes': None})

        self.assertIn('€300,000', incomplete)
        self.assertNotIn('None', incomplete)

    def test_main_py_workflow_validation(self):
        """Test that data from main.py workflow is properly structured for MongoDB and Telegram"""
        print("\n🧪 TESTING MAIN.PY WORKFLOW VALIDATION")
        print("=" * 60)
        
        # Import main.py functions
        from main import scrape_willhaben, scrape_immo_kurier
        
        # Mock the scrapers to return test data
        test_listings = [self.create_test_listing_data("willhaben")]
        
        with patch('main.WillhabenScraper') as mock_willhaben_class, \
             patch('main.ImmoKurierScraper') as mock_immo_kurier_class, \
             patch('main.save_listings_to_mongodb'):
            
            # Mock scraper instances
            mock_willhaben = Mock()
            mock_willhaben.scrape_search_agent_page.return_value = test_listings
            mock_willhaben_class.return_value = mock_willhaben
            
            mock_immo_kurier = Mock()
            mock_immo_kurier.scrape_search_results.return_value = test_listings
            mock_immo_kurier_class.return_value = mock_immo_kurier
            
            # Test Willhaben workflow - fix function signature
            print("🔍 Testing Willhaben workflow...")
            willhaben_listings, source = scrape_willhaben(self.config, max_pages=1)
            self.assertEqual(source, "willhaben")
            self.assertIsInstance(willhaben_listings, list)
            
            # Test Immo Kurier workflow - fix function signature
            print("🔍 Testing Immo Kurier workflow...")
            immo_kurier_listings, source = scrape_immo_kurier(self.config, max_pages=1)
            self.assertEqual(source, "immo_kurier")
            self.assertIsInstance(immo_kurier_listings, list)
            
            print("✅ Main.py workflow validation passed!")

    def test_schema_and_enum_for_all_sources(self):
        """Test that all sources (Willhaben, Immo Kurier, derStandard) have the full unified schema and source_enum"""
        required_fields = [
            'url', 'title', 'bezirk', 'address', 'price_total', 'area_m2', 'rooms', 'year_built', 'floor',
            'condition', 'heating', 'parking', 'betriebskosten', 'energy_class', 'hwb_value', 'fgee_value',
            'heating_type', 'energy_carrier', 'available_from', 'special_features', 'monatsrate', 'own_funds',
            'price_per_m2', 'ubahn_walk_minutes', 'school_walk_minutes', 'calculated_monatsrate',
            'mortgage_details', 'total_monthly_cost', 'infrastructure_distances', 'image_url',
            'structured_analysis', 'sent_to_telegram', 'processed_at', 'local_image_path', 'source', 'source_enum'
        ]

        for source in ('willhaben', 'immo_kurier', 'derstandard'):
            data = {**self.create_test_listing_data(source), 'source_enum': source}
            listing = StructuredAnalyzer.normalize_listing_schema(data)

            for field in required_fields:
                self.assertIn(field, listing, f"{source}: Missing field {field}")
            self.assertEqual(listing['source_enum'], source)

    def create_test_listing_data(self, source: str) -> Dict[str, Any]:
        """Create comprehensive test listing data"""
        # Set URL based on source
        if source == 'willhaben':
            url = 'https://www.willhaben.at/test-listing'
        elif source == 'immo_kurier':
            url = 'https://immo.kurier.at/test-listing'
        elif source == 'derstandard':
            url = 'https://immobilien.derstandard.at/test-listing'
        else:
            url = f'https://www.{source}.at/test-listing'
        
        return {
            'url': url,
            'title': 'Beautiful 3-Room Apartment in Vienna',
            'bezirk': '1070',
            'address': 'Neubaugasse 12, 1070 Wien',
            'price_total': 450000,
            'area_m2': 85.0,
            'rooms': 3,
            'year_built': 1980,
            'floor': '3. Stock',
            'condition': 'saniert',
            'heating': 'Fernwärme',
            'parking': 'Tiefgarage',
            'betriebskosten': 180.0,
            'energy_class': 'B',
            'hwb_value': 120.0,
            'heating_type': 'Gas',
            'energy_carrier': 'Gas',
            'available_from': 'sofort',
            'special_features': 'Balkon, Lift',
            'price_per_m2': 5294.12,
            'calculated_monatsrate': 1850.0,
            'mortgage_details': '(€90,000 DP, 3.5% Zins, 30 Jahre)',
            'total_monthly_cost': 2030.0,
            'ubahn_walk_minutes': 8,
            'school_walk_minutes': 12,
            'infrastructure_distances': {
                'U-Bahn': {'distance_m': 640, 'raw': 'U-Bahn <640m'},
                'Schule': {'distance_m': 960, 'raw': 'Schule <960m'},
                'Supermarkt': {'distance_m': 200, 'raw': 'Supermarkt <200m'},
                'Bank': {'distance_m': 300, 'raw': 'Bank <300m'}
            },
            'source': source,
            'processed_at': time.time(),
            'sent_to_telegram': False
        }

if __name__ == '__main__':
    unittest.main(verbosity=2) 
