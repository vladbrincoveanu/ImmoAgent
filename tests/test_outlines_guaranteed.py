"""LightweightAnalyzer reads the facts a description states, from text and from HTML."""
import unittest

from Project.Application.analyzer import LightweightAnalyzer


class TestOutlinesGuaranteed(unittest.TestCase):
    def test_outlines_guaranteed(self):
        sample_listing = {
            "url": "https://example.com/listing/123",
            "bezirk": "1010 Wien",
            "price_total": 450000,
            "area_m2": 65,
            "rooms": 2,
            "address": "Stephansplatz 1, 1010 Wien",
            "description": "Schöne 2-Zimmer-Wohnung im Herzen von Wien. Baujahr 1995, 3. Stock, komplett renoviert, Fernwärme, Tiefgarage vorhanden. Monatsrate: €1,850, Eigenkapital: €90,000, Betriebskosten: €180/Monat",
            "details": "Heizung: Fernwärme, Zustand: renoviert, Stellplatz: Tiefgarage"
        }
        analyzer = LightweightAnalyzer()

        result = analyzer.analyze_listing(sample_listing)

        self.assertEqual(result.get('year_built'), 1995)
        self.assertIn("3", result.get('floor') or '')
        self.assertIn("renoviert", result.get('condition') or '')
        self.assertIn("Fernwärme", result.get('heating') or '')
        self.assertIn("Tiefgarage", result.get('parking') or '')
        self.assertAlmostEqual(result.get('own_funds'), 90000.0, delta=1000.0)
        self.assertAlmostEqual(result.get('betriebskosten'), 180.0, delta=10.0)

        html_content = f"""
        <html><body>
        <h1>Wohnung in Wien</h1>
        <p>Beschreibung: {sample_listing['description']}</p>
        <ul>
            <li>Baujahr: 1995</li>
            <li>Stock: 3. Stock</li>
            <li>Zustand: renoviert</li>
            <li>Heizung: Fernwärme</li>
            <li>Parken: Tiefgarage</li>
        </ul>
        </body></html>
        """

        result_html = analyzer.analyze_listing_content(sample_listing, html_content)

        self.assertEqual(result_html.get('year_built'), 1995)
        self.assertIn("3", result_html.get('floor') or '')

        empty = analyzer.analyze_listing({"description": "Leere Beschreibung"})

        self.assertGreaterEqual(len([k for k, v in empty.items() if v is None and k != 'confidence']), 8)


if __name__ == '__main__':
    unittest.main()
