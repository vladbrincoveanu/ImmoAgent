"""run_top5 reads all-time homes and leaves out the ones sent recently."""
import os
import sys
import time
from uuid import uuid4

import pytest

sys.path.insert(0, os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), 'Project'))

from Integration.mongodb_handler import MongoDBHandler  # noqa: E402


def test_run_top5_behavior():
    uri = os.environ.get('MONGODB_URI', '')
    if not uri.startswith(('mongodb://localhost:', 'mongodb://127.0.0.1:')):
        pytest.skip('Requires local MongoDB')
    mongo = MongoDBHandler(uri=uri, db_name='immo_ci_top5_' + uuid4().hex, maintain_indexes=False)
    try:
        now = time.time()
        for n, (name, age_days, sent) in enumerate((('new', 0, False), ('old', 30, False), ('sent', 0, True))):
            mongo.db.listings.insert_one({
                'url': f'https://www.willhaben.at/iad/immobilien/d/eigentumswohnung/wien/{name}',
                'source_enum': 'willhaben', 'bezirk': '1100', 'address': f'Testgasse {n}, 1100 Wien',
                'price_total': 300000 + n * 10000, 'area_m2': 60.0 + n, 'rooms': 3,
                'processed_at': now - age_days * 86400,
                'sent_to_telegram': sent, 'sent_to_telegram_at': now if sent else None})

        def names(**kwargs):
            return {row['url'].rsplit('/', 1)[1] for row in mongo.get_top_listings(limit=10, min_score=0, **kwargs)}

        assert names(days_old=7, exclude_recently_sent=False) == {'new', 'sent'}
        assert names(days_old=365, exclude_recently_sent=False) == {'new', 'old', 'sent'}
        assert names(days_old=365, exclude_recently_sent=True, recently_sent_days=7) == {'new', 'old'}
    finally:
        mongo.client.drop_database(mongo.db.name)
        mongo.close()
