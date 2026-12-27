#!/usr/bin/env python3
"""
Integration test that mimics main.py workflow
Tests complete pipeline: scraping -> analysis -> MongoDB -> Telegram
"""

import sys
import os
import time
import unittest
from dataclasses import replace
from unittest.mock import MagicMock
from uuid import uuid4

# Add parent directory to path for imports
sys.path.append(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from Project.Application.scraping.willhaben_scraper import WillhabenScraper
from Project.Integration.mongodb_handler import MongoDBHandler
from Project.Domain.listing import Listing
from Project.Domain.sources import Source

class TestMainIntegration(unittest.TestCase):
    def setUp(self):
        """Set up test environment with mock components"""
        # Mock config
        self.mock_config = {
            'criteria': {
                'price_min': 200000,
                'price_max': 800000,
                'area_min': 70,
                'rooms_min': 3,
                'year_built_min': 1970,
                'down_payment_min': 60000,
                'interest_rate_max': 3.5,
                'ubahn_walk_max': 25,
                'school_walk_max': 20
            },
            'telegram_bot_token': 'mock_token',
            'telegram_chat_id': 'mock_chat_id',
            'mongodb_uri': 'mongodb://localhost:27017/',
            'max_pages': 1
        }
        
        # Mock listing data that should pass all criteria
        self.sample_listing_data = {
            'url': 'https://www.willhaben.at/iad/immobilien/eigentumswohnung/test-listing',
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
            }
        }

    def test_complete_pipeline_validation(self):
        """A listing inside the configured criteria passes, one outside any limit does not."""
        scraper = WillhabenScraper(config=self.mock_config, mongo=MagicMock())
        fields = {key: self.sample_listing_data[key] for key in ('url', 'price_total', 'rooms', 'year_built')}
        listing = Listing(source=Source.WILLHABEN, **fields)

        self.assertTrue(scraper.meets_criteria(listing))
        for key, value in (('price_total', 199999), ('price_total', 800001), ('rooms', 2), ('year_built', 1969)):
            self.assertFalse(scraper.meets_criteria(replace(listing, **{key: value})), (key, value))

    def test_pipeline_storage(self):
        """The listing is stored, in a throwaway local database only."""
        uri = os.environ.get('MONGODB_URI', '')
        if not uri.startswith(('mongodb://localhost:', 'mongodb://127.0.0.1:')):
            self.skipTest('Requires local MongoDB')
        mongo = MongoDBHandler(uri=uri, db_name='immo_ci_main_' + uuid4().hex, maintain_indexes=False)
        try:
            self.assertTrue(mongo.insert_listing(
                {**self.sample_listing_data, 'source_enum': 'willhaben', 'processed_at': time.time()}))
        finally:
            mongo.client.drop_database(mongo.db.name)
            mongo.close()

if __name__ == '__main__':
    unittest.main() 
