"""The analyzers start and answer without hanging."""
import signal
import unittest

from Project.Application.analyzer import StructuredAnalyzer, OutlinesAnalyzer


def timeout_handler(signum, frame):
    raise TimeoutError('the analyzer is hanging')


class TestFastStartup(unittest.TestCase):
    def guard(self, seconds):
        self.addCleanup(signal.signal, signal.SIGALRM, signal.signal(signal.SIGALRM, timeout_handler))
        self.addCleanup(signal.alarm, 0)
        signal.alarm(seconds)

    def test_fast_startup(self):
        self.guard(30)
        analyzer = StructuredAnalyzer()

        self.assertTrue(analyzer.is_available())
        result = analyzer.analyze_listing(
            {"description": "Schöne 3-Zimmer-Wohnung, Baujahr 1995, 3. Stock, renoviert, Fernwärme"})
        self.assertEqual((result['year_built'], result['floor']), (1995, '3. Stock'))

    def test_outlines_speed(self):
        self.guard(20)

        self.assertIsInstance(OutlinesAnalyzer().is_available(), bool)


if __name__ == "__main__":
    unittest.main()
