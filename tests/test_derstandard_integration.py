#!/usr/bin/env python3
"""
Comprehensive Integration Tests for derStandard Scraper
Tests real crawling, data validation, MongoDB integration, and Telegram messaging
"""

import sys
import os
import unittest
from unittest.mock import MagicMock, Mock, patch
from uuid import uuid4

import pytest

# Add parent directory to path for imports
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from Project.Application.scraping.derstandard_scraper import DerStandardScraper
from Project.Integration.mongodb_handler import MongoDBHandler
from Project.Integration.telegram_bot import TelegramBot
from Project.Application.analyzer import StructuredAnalyzer

class TestDerStandardIntegration(unittest.TestCase):
    """Integration tests for derStandard scraper"""
    
    def setUp(self):
        """Set up test environment"""
        self.scraper = DerStandardScraper(use_selenium=False, mongo=MagicMock())  # Use requests for testing
        
        self.sample_listing_data = {
            'url': 'https://immobilien.derstandard.at/immobilien/test-listing',
            'title': 'Test Wohnung in Wien',
            'price_total': 450000,
            'area_m2': 85.5,
            'rooms': 3.5,
            'address': 'Teststraße 123, 1010 Wien',
            'bezirk': '1010',
            'year_built': 1995,
            'condition': 'Sehr gut',
            'heating': 'Fernwärme',
            'energy_class': 'A',
            'image_url': 'https://example.com/image.jpg',
            'source': 'derstandard',
            'source_enum': 'DERSTANDARD'
        }
    
    def test_derstandard_scraper_initialization(self):
        """Test derStandard scraper initialization"""
        assert self.scraper is not None
        assert self.scraper.base_url == "https://immobilien.derstandard.at"
        assert self.scraper.search_url == "https://immobilien.derstandard.at/suche/wien/kaufen-wohnung?roomCountFrom=3"
        assert self.scraper.session is not None
    
    def test_extract_price(self):
        """Test price extraction from various formats"""
        test_cases = [
            ("€450.000", 450000.0),
            ("450.000 €", 450000.0),
            ("450000", 450000.0),
            ("450,000", 450000.0),
            ("€ 450.000,00", 450000.0),
            ("450k", 450000.0),  # 450k = 450 * 1000 = 450000
            ("", None),
            ("Preis auf Anfrage", None)
        ]
        
        for price_text, expected in test_cases:
            result = self.scraper.extract_price(price_text)
            if expected is None:
                assert result is None, f"Expected None for '{price_text}', got {result}"
            else:
                assert result == expected, f"Expected {expected} for '{price_text}', got {result}"
    
    def test_extract_area(self):
        """Test area extraction from various formats"""
        test_cases = [
            ("85,5 m²", 85.5),
            ("85.5 m²", 85.5),
            ("85 m²", 85.0),
            ("85qm", 85.0),
            ("85 Quadratmeter", 85.0),
            ("", None),
            ("Fläche auf Anfrage", None)
        ]
        
        for area_text, expected in test_cases:
            result = self.scraper.extract_area(area_text)
            if expected is None:
                assert result is None
            else:
                assert result == expected
    
    def test_extract_rooms(self):
        """Test rooms extraction from various formats"""
        test_cases = [
            ("3,5 Zimmer", 3.5),
            ("3.5 Zimmer", 3.5),
            ("3 Zimmer", 3.0),
            ("3 Zi.", 3.0),
            ("3 rooms", 3.0),
            ("", None),
            ("Zimmer auf Anfrage", None)
        ]
        
        for rooms_text, expected in test_cases:
            result = self.scraper.extract_rooms(rooms_text)
            if expected is None:
                assert result is None
            else:
                assert result == expected
    
    def test_extract_district(self):
        """Test district extraction from addresses"""
        test_cases = [
            ("Teststraße 123, 1010 Wien", "1010"),
            ("Teststraße 123, 1020 Wien", "1020"),
            ("Teststraße 123, Innere Stadt", "1010"),
            ("Teststraße 123, Leopoldstadt", "1020"),
            ("Teststraße 123, Wien", None),
            ("", None)
        ]
        
        for address, expected in test_cases:
            result = self.scraper.extract_district(address)
            assert result == expected
    
    def test_extract_year(self):
        """Test year extraction from various formats"""
        test_cases = [
            ("Baujahr 1995", 1995),
            ("1995 erbaut", 1995),
            ("Jahr 1995", 1995),
            ("1995", 1995),
            ("", None),
            ("Baujahr unbekannt", None),
            ("2025", None),  # Future year
            ("1800", None)   # Too old
        ]
        
        for year_text, expected in test_cases:
            result = self.scraper.extract_year(year_text)
            assert result == expected
    
    def test_extract_energy_class(self):
        """Test energy class extraction"""
        test_cases = [
            ("Energieklasse A", "A"),
            ("A+", "A+"),
            ("Energieklasse B", "B"),
            ("C", "C"),
            ("", None),
            ("Energieklasse unbekannt", None)
        ]
        
        for energy_text, expected in test_cases:
            result = self.scraper.extract_energy_class(energy_text)
            assert result == expected
    
    def test_get_walking_times(self):
        """Test walking times for districts"""
        # Test known districts
        ubahn, school = self.scraper.get_walking_times("1010")
        assert ubahn == 3
        assert school == 5
        
        ubahn, school = self.scraper.get_walking_times("1100")
        assert ubahn == 8
        assert school == 8
        
        # Test unknown district (should return defaults)
        ubahn, school = self.scraper.get_walking_times("9999")
        assert ubahn == 10
        assert school == 8
    
    def test_validate_listing_data(self):
        """Test listing data validation"""
        # Valid listing
        valid_listing = {
            'url': 'https://example.com',
            'price_total': 450000,
            'area_m2': 85.5,
            'rooms': 3.5,
            'bezirk': '1010',
            'address': 'Teststraße 123, 1010 Wien'
        }
        assert self.scraper.validate_listing_data(valid_listing) == True
        
        # Invalid listings
        invalid_cases = [
            {},  # Empty
            {'url': 'https://example.com'},  # Missing required fields
            {'url': 'https://example.com', 'price_total': 5000, 'area_m2': 85.5, 'rooms': 3.5, 'bezirk': '1010', 'address': 'Test'},  # Too cheap
            {'url': 'https://example.com', 'price_total': 450000, 'area_m2': 15, 'rooms': 3.5, 'bezirk': '1010', 'address': 'Test'},  # Too small
            {'url': 'https://example.com', 'price_total': 450000, 'area_m2': 85.5, 'rooms': 0.5, 'bezirk': '1010', 'address': 'Test'}  # Invalid rooms
        ]
        
        for invalid_listing in invalid_cases:
            assert self.scraper.validate_listing_data(invalid_listing) == False
    
    def test_normalize_listing_schema(self):
        """Test schema normalization"""
        normalized = StructuredAnalyzer.normalize_listing_schema(self.sample_listing_data)
        
        # Check required fields are present
        required_fields = [
            'url', 'title', 'bezirk', 'address', 'price_total', 'area_m2', 
            'rooms', 'year_built', 'floor', 'condition', 'heating', 'parking',
            'betriebskosten', 'energy_class', 'hwb_value', 'fgee_value',
            'heating_type', 'energy_carrier', 'available_from', 'special_features',
            'monatsrate', 'own_funds', 'price_per_m2', 'ubahn_walk_minutes',
            'school_walk_minutes', 'calculated_monatsrate', 'mortgage_details',
            'total_monthly_cost', 'infrastructure_distances', 'image_url',
            'structured_analysis', 'sent_to_telegram', 'processed_at',
            'local_image_path', 'source', 'source_enum'
        ]
        
        for field in required_fields:
            assert field in normalized
        
        # Check source enum is set correctly
        assert normalized['source_enum'] == 'DERSTANDARD'
        
        # Check infrastructure_distances is a dict
        assert isinstance(normalized['infrastructure_distances'], dict)
    
    def test_mongodb_integration(self):
        """A valid listing is stored, in a throwaway local database only."""
        uri = os.environ.get('MONGODB_URI', '')
        if not uri.startswith(('mongodb://localhost:', 'mongodb://127.0.0.1:')):
            self.skipTest('Requires local MongoDB')
        handler = MongoDBHandler(uri=uri, db_name='immo_ci_derstandard_' + uuid4().hex, maintain_indexes=False)
        try:
            self.assertTrue(handler.insert_listing(self.sample_listing_data))
        finally:
            handler.client.drop_database(handler.db.name)
            handler.close()

    @patch('Project.Integration.telegram_bot.requests.post')
    def test_telegram_integration(self, mock_post):
        """Test Telegram integration"""
        # Mock successful Telegram response
        mock_response = Mock()
        mock_response.status_code = 200
        mock_response.json.return_value = {'ok': True}
        mock_post.return_value = mock_response
        
        # Test sending to Telegram
        bot = TelegramBot('test_token', 'test_chat_id')
        result = bot.send_message(self.sample_listing_data)
        
        assert result == True
        mock_post.assert_called_once()
        
        # Verify message format
        call_args = mock_post.call_args
        data = call_args[1]['data']  # Telegram bot uses 'data' not 'json'
        assert data['parse_mode'] == 'HTML'
        assert 'DERSTANDARD' in str(data['text'])  # Should mention the source
        assert self.sample_listing_data['url'] in str(data['text'])
    
    @pytest.mark.smoke
    def test_real_crawling_limited(self):
        """Test real crawling with limited scope (1 page, 1 listing)"""
        # This test should be skipped in CI/CD environments
        if os.getenv('CI') or os.getenv('GITHUB_ACTIONS'):
            self.skipTest("Skipping real crawling in CI environment")

        urls = self.scraper.extract_listing_urls(self.scraper.search_url, max_pages=1)
        if not self.scraper.source_available:
            self.skipTest(f"derStandard unreachable: {self.scraper.source_unavailable_reason}")
        self.assertTrue(urls)

        listing = self.scraper.scrape_single_listing(urls[0])

        self.assertIsNotNone(listing)
        self.assertTrue(listing.url)
        self.assertEqual(listing.source.name, 'DERSTANDARD')
        found = [field for field in ('price_total', 'area_m2', 'rooms', 'bezirk', 'address')
                 if getattr(listing, field)]
        self.assertGreaterEqual(len(found), 2)
        for field in ('price_total', 'area_m2', 'rooms'):
            if getattr(listing, field):
                self.assertIsInstance(getattr(listing, field), (int, float))
        if listing.bezirk:
            self.assertEqual(len(listing.bezirk), 4)

    def test_error_handling(self):
        """Test error handling in scraper"""
        # Test with invalid URL
        result = self.scraper.scrape_single_listing("https://invalid-url-that-does-not-exist.com")
        assert result is None
        
        # Test with empty HTML
        result = self.scraper.scrape_single_listing("data:text/html,<html></html>")
        assert result is None or result.get('title') is None
    
    def test_data_consistency(self):
        """Test data consistency across the pipeline"""
        # Normalize the data
        normalized = StructuredAnalyzer.normalize_listing_schema(self.sample_listing_data)
        
        # Check that normalize_listing_schema preserves existing values
        # It doesn't calculate price_per_m2, it just copies the existing value
        if self.sample_listing_data.get('price_total') and self.sample_listing_data.get('area_m2'):
            # The normalized data should have the same price_per_m2 as the original (if it exists)
            if self.sample_listing_data.get('price_per_m2') is not None:
                assert normalized['price_per_m2'] == self.sample_listing_data['price_per_m2']
            else:
                # If original doesn't have it, normalized shouldn't either
                assert normalized['price_per_m2'] is None
        
        # Check walking times are set
        if normalized.get('bezirk'):
            assert normalized['ubahn_walk_minutes'] is not None
            assert normalized['school_walk_minutes'] is not None
            assert isinstance(normalized['ubahn_walk_minutes'], int)
            assert isinstance(normalized['school_walk_minutes'], int)
        
        # Check all required fields have values (not None)
        required_fields = ['url', 'source_enum']
        for field in required_fields:
            assert normalized.get(field) is not None
        
        # Check that source_enum is set correctly
        assert normalized['source_enum'] == 'DERSTANDARD'
    
if __name__ == "__main__":
    unittest.main() 
