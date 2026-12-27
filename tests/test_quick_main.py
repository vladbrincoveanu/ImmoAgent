"""The scraper and the analyzer work without hanging."""
import signal
import unittest
from unittest.mock import MagicMock

import pytest
import requests

from Project.Application.scraping.willhaben_scraper import WillhabenScraper
from Project.Application.analyzer import StructuredAnalyzer


def timeout_handler(signum, frame):
    raise TimeoutError('the system is hanging')


class TestQuickMain(unittest.TestCase):
    def guard(self, seconds):
        self.addCleanup(signal.signal, signal.SIGALRM, signal.signal(signal.SIGALRM, timeout_handler))
        self.addCleanup(signal.alarm, 0)
        signal.alarm(seconds)

    @pytest.mark.smoke
    def test_system_startup(self):
        url = "https://www.willhaben.at/iad/immobilien/d/eigentumswohnung/wien/wien-1220-donaustadt/familienfreundlich-hell-3-zimmer-wohnung-mit-eigengarten-777958996/"
        try:
            requests.get(url, headers={'User-Agent': 'Mozilla/5.0'}, timeout=15).raise_for_status()
        except requests.RequestException as e:
            self.skipTest(f"Willhaben unreachable: {e}")
        self.guard(60)
        mongo = MagicMock()
        mongo.source_meta_collection.find_one_and_update.return_value = {'wait_ms': 0}

        self.assertTrue(WillhabenScraper(config={'criteria': {}}, mongo=mongo).scrape_single_listing(url))

    def test_analyzer_performance(self):
        self.guard(30)
        analyzer = StructuredAnalyzer()
        if not analyzer.is_available():
            self.skipTest('analyzer not available')

        result = analyzer.analyze_listing(
            {"price_total": 380000, "area_m2": 73.27, "rooms": 3, "address": "1220 Wien, Donaustadt"})

        self.assertIsInstance(result, dict)


if __name__ == '__main__':
    unittest.main()
