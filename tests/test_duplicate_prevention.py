"""Homes marked as sent stay out of the next top-listings report."""

import os
import sys
import time
from unittest.mock import MagicMock

import pytest

sys.path.insert(0, os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), 'Project'))

from Integration.mongodb_handler import MongoDBHandler  # noqa: E402


class FakeListings:
    """In-memory stand-in: no configured database may be read or marked."""

    def __init__(self, rows):
        self.rows = rows

    def find(self, query, projection=None):
        if 'sent_to_telegram' in query:
            cutoff = query['sent_to_telegram_at']['$gte']
            return [row for row in self.rows
                    if row.get('sent_to_telegram') and row.get('sent_to_telegram_at', 0) >= cutoff]
        cursor = MagicMock()
        cursor.sort.return_value = [dict(row) for row in self.rows]
        return cursor

    def _update(self, urls, update):
        matched = [row for row in self.rows if row['url'] in urls]
        for row in matched:
            row.update(update['$set'])
        return MagicMock(matched_count=len(matched), modified_count=len(matched))

    def update_one(self, query, update):
        return self._update([query['url']], update)

    def update_many(self, query, update):
        return self._update(query['url']['$in'], update)


@pytest.fixture
def mongo():
    rows = [{'url': f'https://www.willhaben.at/iad/immobilien/d/eigentumswohnung/wien/flat-{n}',
             'source_enum': 'willhaben', 'bezirk': '1100', 'address': f'Testgasse {n}, 1100 Wien',
             'price_total': 300000 + n * 10000, 'area_m2': 60.0 + n, 'rooms': 3,
             'processed_at': time.time()} for n in range(3)]
    handler = MongoDBHandler.__new__(MongoDBHandler)
    handler.client = MagicMock()
    handler.collection = FakeListings(rows)
    handler.db = MagicMock(listings=handler.collection)
    return handler


def top_urls(mongo):
    return {row['url'] for row in mongo.get_top_listings(limit=10, min_score=0, days_old=30)}


def test_duplicate_prevention(mongo):
    before = top_urls(mongo)
    assert len(before) == 3
    sent = sorted(before)[:2]

    mongo.mark_listings_sent([{'url': url} for url in sent])

    assert top_urls(mongo) == before - set(sent)


def test_mark_sent_functionality(mongo):
    url = mongo.collection.rows[0]['url']

    assert mongo.mark_sent(url)

    assert mongo.get_recently_sent_listings(days=7) == [url]
