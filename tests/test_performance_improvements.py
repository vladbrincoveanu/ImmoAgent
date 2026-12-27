"""The Outlines analyzer loads in the background, stays small and answers without raising."""
import os
import time
import unittest

from Project.Application.analyzer import OutlinesAnalyzer


class TestPerformanceImprovements(unittest.TestCase):
    def test_timeout_handling(self):
        analyzer = OutlinesAnalyzer(timeout_seconds=30)

        is_available = analyzer.is_available()

        self.assertIsInstance(is_available, bool)
        if is_available:
            self.assertIsInstance(analyzer.analyze_listing(
                {"price_total": 380000, "area_m2": 73.27, "rooms": 3, "address": "1220 Wien, Donaustadt"}), dict)

    def test_lazy_loading(self):
        start = time.time()

        analyzer = OutlinesAnalyzer()

        self.assertLess(time.time() - start, 2)
        self.assertTrue(analyzer._initialization_started)

    def test_concurrent_access(self):
        analyzers = [OutlinesAnalyzer() for _ in range(3)]

        for analyzer in analyzers:
            self.assertIsInstance(analyzer.is_available(), bool)

    def test_memory_usage(self):
        try:
            import psutil
        except ImportError:
            self.skipTest('psutil is not installed')
        process = psutil.Process(os.getpid())
        before = process.memory_info().rss

        analyzers = []
        for _ in range(3):
            analyzers.append(OutlinesAnalyzer())
            analyzers[-1].is_available()

        self.assertLess(process.memory_info().rss - before, 100 * 1024 * 1024)
        self.assertEqual(len({id(analyzer.model) for analyzer in analyzers}), 1)


if __name__ == '__main__':
    unittest.main()
