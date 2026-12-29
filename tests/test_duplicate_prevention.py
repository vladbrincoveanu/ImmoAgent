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

    def find(self, query, projection=None, **options):
        if 'sent_to_telegram' in query:
            cutoff = query['sent_to_telegram_at']['$gte']
            return [row for row in self.rows
                    if row.get('sent_to_telegram') and row.get('sent_to_telegram_at', 0) >= cutoff]
        return [dict(row) for row in self.rows]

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


HOME = {'title': 'Wohnen mit Aussicht – Preiswerte 3-Zimmer-Loggia-Wohnung', 'bezirk': '1050',
        'price_total': 315000, 'area_m2': 80, 'rooms': 3}


def ad(name, portal, **changes):
    urls = {'willhaben': 'https://www.willhaben.at/iad/immobilien/d/eigentumswohnung/wien/',
            'immo_kurier': 'https://www.dibeo.at/expose/', 'nachrichten': 'https://immobilien.nachrichten.at/immobilien/'}
    return {**HOME, 'url': urls[portal] + name, 'source_enum': portal, 'processed_at': time.time(),
            'address': f'{portal}, 1050 Wien', **changes}


def reported(mongo, rows, **options):
    mongo.collection.rows[:] = rows
    return sorted(row['url'].rsplit('/', 1)[1]
                  for row in mongo.get_top_listings(limit=10, min_score=0, days_old=30, recently_sent_days=14, **options))


def test_a_home_on_three_portals_is_reported_once_and_not_again_the_next_day(mongo):
    rows = [ad('w1', 'willhaben'), ad('k1', 'immo_kurier', title='Wohnen mit Aussicht -  preiswerte 3-Zimmer-Loggia-Wohnung'),
            ad('n1', 'nachrichten', bezirk='5', area_m2=80.0)]
    first = reported(mongo, rows)
    assert len(first) == 1

    marked_at = mongo.mark_listings_sent([row for row in mongo.collection.rows if row['url'].endswith(first[0])])
    assert reported(mongo, list(mongo.collection.rows)) == []

    # Weekly reports ignore what was sent, but still name the home only once.
    assert len(reported(mongo, list(mongo.collection.rows), exclude_recently_sent=False)) == 1

    # A failed send takes the marker back, so the next report may offer the home again.
    for row in mongo.collection.rows:
        if row.get('sent_to_telegram_at') == marked_at:
            del row['sent_to_telegram'], row['sent_to_telegram_at']
    assert len(reported(mongo, list(mongo.collection.rows))) == 1


@pytest.mark.parametrize('days, expected', [(13, []), (15, ['k1', 'w1'])])
def test_a_home_sent_on_another_portal_stays_out_for_14_days(mongo, days, expected):
    sent = ad('w1', 'willhaben', sent_to_telegram=True, sent_to_telegram_at=time.time() - days * 86400)
    found = reported(mongo, [sent, ad('k1', 'immo_kurier')])
    assert found == [] if not expected else len(found) == 1 and found[0] in expected


@pytest.mark.parametrize('changes', [
    {'price_total': 316000}, {'area_m2': 81}, {'rooms': 2}, {'bezirk': '1060'},
    {'title': 'Wohnen mit Aussicht – Preiswerte 3-Zimmer-Balkon-Wohnung'},
    {'unit_number': '8'},
])
def test_a_different_flat_is_never_taken_for_the_one_already_sent(mongo, changes):
    sent = ad('w1', 'willhaben', unit_number='7', sent_to_telegram=True, sent_to_telegram_at=time.time())
    assert reported(mongo, [sent, ad('k1', 'immo_kurier', **changes)]) == ['k1']


def test_similar_flats_on_one_portal_both_stay(mongo):
    # New buildings advertise flats that share the title, price and size.
    sent = ad('w1', 'willhaben', address='Testgasse 1/7, 1050 Wien', sent_to_telegram=True, sent_to_telegram_at=time.time())
    assert reported(mongo, [sent, ad('w2', 'willhaben', address='Testgasse 1/8, 1050 Wien')]) == ['w2']


@pytest.mark.parametrize('field', ['title', 'price_total', 'area_m2', 'rooms', 'bezirk'])
def test_a_missing_fact_is_not_a_match(field):
    from Application.purchase_ranking import without_repeated_homes

    first, second = ({**ad(name, portal), field: None} for name, portal in (('w1', 'willhaben'), ('k1', 'immo_kurier')))
    assert without_repeated_homes([second], [first]) == [second]


def test_a_short_title_is_not_a_match():
    from Application.purchase_ranking import without_repeated_homes

    first, second = ad('w1', 'willhaben', title='3-Zimmer-Wohnung'), ad('k1', 'immo_kurier', title='3-Zimmer-Wohnung')
    assert without_repeated_homes([second], [first]) == [second]
