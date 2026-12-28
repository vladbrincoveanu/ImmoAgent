#!/usr/bin/env python3
"""
Speed and accuracy of the regex analyzers
"""

import time
import unittest
import statistics
from random import Random
from typing import Dict, List

from Project.Application.analyzer import LightweightAnalyzer, StructuredAnalyzer

class TestOutlinesVsScraper(unittest.TestCase):
    def setUp(self):
        """Set up test data"""
        # Create a larger, more realistic test dataset
        self.test_listings = self._generate_realistic_test_data()
        
        # Expected data for accuracy testing
        self.expected_data = self._generate_expected_data()

    def _generate_realistic_test_data(self) -> List[Dict]:
        """Generate realistic test data with various scenarios"""
        base_listings = [
            {
                "url": "https://example.com/listing1",
                "bezirk": "1070",
                "price_total": 450000,
                "area_m2": 85.0,
                "rooms": 3,
                "address": "Neubaugasse 12, 1070 Wien",
                "description": """
                Schöne 3-Zimmer-Wohnung im 2. Stock, Baujahr 1980, vollständig saniert.
                Zentralheizung mit Fernwärme. Tiefgaragenstellplatz verfügbar.
                Monatsrate ca. €1.850, Eigenkapital €90.000 erforderlich.
                Betriebskosten €180 monatlich.
                """,
                "details": "Erstbezug nach Sanierung, Lift vorhanden, Balkon"
            },
            {
                "url": "https://example.com/listing2", 
                "bezirk": "1010",
                "price_total": 650000,
                "area_m2": 95.0,
                "rooms": 4,
                "address": "Stephansplatz 5, 1010 Wien",
                "description": """
                Luxuriöse 4-Zimmer-Wohnung im 1. Stock, Baujahr 1995, erstbezug.
                Fußbodenheizung, Tiefgarage, Lift. Monatsrate €2.200.
                Eigenkapital €120.000, Betriebskosten €250/Monat.
                """,
                "details": "Premium Lage, hochwertige Ausstattung"
            },
            {
                "url": "https://example.com/listing3",
                "bezirk": "1040", 
                "price_total": 380000,
                "area_m2": 65.0,
                "rooms": 2,
                "address": "Wiedner Hauptstraße 15, 1040 Wien",
                "description": """
                2-Zimmer-Wohnung im 4. Stock, Baujahr 1975, renoviert.
                Gasheizung, Stellplatz im Hof. Monatsrate €1.400.
                Eigenkapital €70.000, Betriebskosten €150/Monat.
                """,
                "details": "Ruhige Lage, guter Zustand"
            },
            {
                "url": "https://example.com/listing4",
                "bezirk": "1080",
                "price_total": 520000,
                "area_m2": 78.0,
                "rooms": 3,
                "address": "Josefstädter Straße 8, 1080 Wien",
                "description": """
                Charmante 3-Zimmer-Wohnung im 3. Stock, Baujahr 1965, teilweise renoviert.
                Zentralheizung, Garage vorhanden. Monatsrate €1.950.
                Eigenkapital €100.000, Betriebskosten €200/Monat.
                """,
                "details": "Altbau-Charme, hohe Decken"
            },
            {
                "url": "https://example.com/listing5",
                "bezirk": "1090",
                "price_total": 580000,
                "area_m2": 82.0,
                "rooms": 3,
                "address": "Alser Straße 25, 1090 Wien",
                "description": """
                Moderne 3-Zimmer-Wohnung im 5. Stock, Baujahr 2010, neuwertig.
                Fernwärme, Tiefgarage, Lift. Monatsrate €2.100.
                Eigenkapital €110.000, Betriebskosten €220/Monat.
                """,
                "details": "Neubau, moderne Ausstattung"
            }
        ]
        
        # Add some edge cases and variations
        edge_cases = [
            {
                "url": "https://example.com/edge1",
                "bezirk": "1020",
                "price_total": 280000,
                "area_m2": 45.0,
                "rooms": 1,
                "address": "Praterstraße 50, 1020 Wien",
                "description": "Kleine 1-Zimmer-Wohnung, Baujahr 1985, renoviert. Gasheizung.",
                "details": "Minimalistische Ausstattung"
            },
            {
                "url": "https://example.com/edge2",
                "bezirk": "1130",
                "price_total": 750000,
                "area_m2": 120.0,
                "rooms": 5,
                "address": "Hietzinger Hauptstraße 100, 1130 Wien",
                "description": """
                Große 5-Zimmer-Wohnung im Erdgeschoss, Baujahr 2005, erstbezug.
                Fußbodenheizung, Doppelgarage. Monatsrate €2.800.
                Eigenkapital €150.000, Betriebskosten €300/Monat.
                """,
                "details": "Luxuriöse Ausstattung, Garten"
            }
        ]
        
        return base_listings + edge_cases

    def _generate_expected_data(self) -> List[Dict]:
        """Generate expected data for accuracy testing"""
        return [
            {
                "year_built": 1980,
                "floor": "2. Stock", 
                "condition": "saniert",
                "heating": "Fernwärme",
                "parking": "Tiefgarage",
                "own_funds": 90000,
                "betriebskosten": 180
            },
            {
                "year_built": 1995,
                "floor": "1. Stock",
                "condition": "erstbezug", 
                "heating": "Fußbodenheizung",
                "parking": "Tiefgarage",
                "own_funds": 120000,
                "betriebskosten": 250
            },
            {
                "year_built": 1975,
                "floor": "4. Stock",
                "condition": "renoviert",
                "heating": "Gas",
                "parking": "Stellplatz", 
                "own_funds": 70000,
                "betriebskosten": 150
            },
            {
                "year_built": 1965,
                "floor": "3. Stock",
                "condition": "teilweise renoviert",
                "heating": "Zentralheizung",
                "parking": "Garage",
                "own_funds": 100000,
                "betriebskosten": 200
            },
            {
                "year_built": 2010,
                "floor": "5. Stock",
                "condition": "neuwertig",
                "heating": "Fernwärme",
                "parking": "Tiefgarage",
                "own_funds": 110000,
                "betriebskosten": 220
            },
            {
                "year_built": 1985,
                "floor": None,
                "condition": "renoviert",
                "heating": "Gas",
                "parking": None,
                "own_funds": None,
                "betriebskosten": None
            },
            {
                "year_built": 2005,
                "floor": "Erdgeschoss",
                "condition": "erstbezug",
                "heating": "Fußbodenheizung",
                "parking": "Doppelgarage",
                "own_funds": 150000,
                "betriebskosten": 300
            }
        ]

    def test_performance_comparison(self):
        """Both analyzers read every listing, and fast."""
        for analyzer in (LightweightAnalyzer(), StructuredAnalyzer()):
            times, successes = [], 0
            for listing, expected in zip(self.test_listings, self.expected_data):
                start = time.perf_counter()
                result = analyzer.analyze_listing(listing)
                times.append(time.perf_counter() - start)
                successes += result['year_built'] == expected['year_built']
            self.assertEqual(successes, len(self.test_listings))
            self.assertLess(statistics.mean(times), 0.01)

    def test_accuracy_comparison(self):
        """Both analyzers get more than 60% of the fields right."""
        fields = ['year_built', 'floor', 'condition', 'heating', 'parking', 'own_funds', 'betriebskosten']
        for analyzer in (LightweightAnalyzer(), StructuredAnalyzer()):
            correct = total = 0
            for listing, expected in zip(self.test_listings, self.expected_data):
                accuracy = self._calculate_accuracy(analyzer.analyze_listing(listing), expected, fields)
                correct += accuracy['correct']
                total += accuracy['total']
            self.assertEqual(total, len(self.expected_data) * len(fields))
            self.assertGreater(correct / total, 0.6)

    def test_scalability_comparison(self):
        """50 listings are all read within 5 seconds."""
        dataset = self._generate_large_dataset(50)
        for analyzer in (LightweightAnalyzer(), StructuredAnalyzer()):
            start = time.perf_counter()
            successes = sum(analyzer.analyze_listing(listing)['year_built'] in (1980, 1995) for listing in dataset)
            self.assertLess(time.perf_counter() - start, 5.0)
            self.assertEqual(successes, 50)

    def _generate_large_dataset(self, size: int) -> List[Dict]:
        """Generate a large dataset for scalability testing"""
        templates = [
            {
                "description": "Schöne Wohnung im {floor}. Stock, Baujahr {year}, {condition}. {heating}. {parking}. Eigenkapital €{own_funds}, Betriebskosten €{betriebskosten}.",
                "year": 1980,
                "floor": "2",
                "condition": "saniert",
                "heating": "Fernwärme",
                "parking": "Tiefgarage",
                "own_funds": 90000,
                "betriebskosten": 180
            },
            {
                "description": "Moderne Wohnung im {floor}. Stock, Baujahr {year}, {condition}. {heating}. {parking}. Eigenkapital €{own_funds}, Betriebskosten €{betriebskosten}.",
                "year": 1995,
                "floor": "1",
                "condition": "erstbezug",
                "heating": "Fußbodenheizung",
                "parking": "Tiefgarage",
                "own_funds": 120000,
                "betriebskosten": 250
            }
        ]
        
        dataset = []
        random = Random(0)
        for i in range(size):
            template = random.choice(templates)
            listing = {
                "url": f"https://example.com/listing{i}",
                "bezirk": f"10{random.randint(10, 30)}",
                "price_total": random.randint(300000, 800000),
                "area_m2": random.uniform(50, 120),
                "rooms": random.randint(1, 5),
                "address": f"Teststraße {i}, Wien",
                "description": template["description"].format(**template),
                "details": "Test details"
            }
            dataset.append(listing)
        
        return dataset

    def _calculate_accuracy(self, actual: Dict, expected: Dict, fields: List[str]) -> Dict:
        """Calculate accuracy between actual and expected results"""
        correct = sum(self._values_match(actual.get(field), expected.get(field)) for field in fields)
        return {'correct': correct, 'total': len(fields)}

    def _values_match(self, actual, expected) -> bool:
        """Check if actual and expected values match (with tolerance for numbers)"""
        if actual is None and expected is None:
            return True
        if actual is None or expected is None:
            return False
        
        # Handle numeric values with tolerance
        if isinstance(actual, (int, float)) and isinstance(expected, (int, float)):
            return abs(actual - expected) <= 1  # Allow 1 unit tolerance
        
        # Handle string values
        if isinstance(actual, str) and isinstance(expected, str):
            return actual.lower() == expected.lower()
        
        # Handle partial string matches
        if isinstance(actual, str) and isinstance(expected, str):
            return expected.lower() in actual.lower() or actual.lower() in expected.lower()
        
        return actual == expected

if __name__ == '__main__':
    unittest.main()
