"""Run the profile migration against real MongoDB, including its write guards."""
import os
from uuid import uuid4

import pytest

from Application.profile_scoring import SCORES_VERSION
from Integration.mongodb_handler import MongoDBHandler, PROFILE_NAMES
from scripts import backfill_profile_scores as backfill


@pytest.fixture
def homes(monkeypatch):
    uri = os.environ.get('MONGODB_URI')
    if not uri or not uri.startswith(('mongodb://localhost:', 'mongodb://127.0.0.1:')):
        pytest.skip('Requires local MongoDB')
    database = 'immo_ci_profiles_' + uuid4().hex
    mongo = MongoDBHandler(uri=uri, db_name=database, maintain_indexes=False)
    monkeypatch.setattr(backfill, 'MongoDBHandler', lambda **kw: MongoDBHandler(uri=uri, db_name=database, **kw))
    try:
        yield mongo.collection
    finally:
        mongo.client.drop_database(database)
        mongo.close()


@pytest.mark.integration
def test_backfill_repairs_legacy_and_missing_scores_once(homes):
    old = dict.fromkeys(PROFILE_NAMES, 0)
    old.update(retiree=99, default=73)
    homes.insert_many([
        {'_id': 'legacy', 'scores': old, 'bezirk': '1010', 'bezirk_score': 0, 'floor_level': 4,
         'renovation_needed_rating': 5, 'score': 31, 'processed_at': 42},
        {'_id': 'missing', 'listing_status': 'taken', 'lift_present': True},
        {'_id': 'partial', 'scores': {**old, 'retiree': None}, 'scores_version': SCORES_VERSION, 'floor_level': 0},
        {'_id': 'current', 'scores': old, 'scores_version': SCORES_VERSION},
        {'_id': 'coop', 'is_genossenschaft': True},
        {'_id': 'transfer', 'coop_kind': 'private_transfer'},
    ])
    before = list(homes.find())
    assert backfill.run_backfill(dry_run=True, batch=2)['updated'] == 3
    assert list(homes.find()) == before
    assert backfill.run_backfill(batch=2)['updated'] == 3
    saved = {row['_id']: row for row in homes.find()}
    legacy = saved['legacy']
    assert legacy['scores'] == {**old, 'retiree': 0, 'diy_renovator': 20, 'bank_loan_ready': 10.8}
    assert legacy['score'] == 31 and legacy['processed_at'] == 42
    assert saved['missing']['listing_status'] == 'taken'
    assert saved['missing']['scores']['retiree'] == saved['partial']['scores']['retiree'] == 25
    for name in ('legacy', 'missing', 'partial'):
        assert saved[name]['scores_version'] == SCORES_VERSION
        assert set(saved[name]['scores']) == set(PROFILE_NAMES)
        assert saved[name]['scores_updated_at']
    for row in before[3:]:
        assert saved[row['_id']] == row
    assert backfill.run_backfill()['updated'] == 0
    assert {row['_id']: row for row in homes.find()} == saved


@pytest.mark.integration
def test_backfill_skips_concurrent_certificate_change_then_retries(homes, monkeypatch):
    homes.insert_one({'_id': 'home'})
    save = MongoDBHandler.backfill_profile_scores

    def before_write(mongo, updates):
        # The certificate job adds evidence without changing processed_at.
        homes.update_one({'_id': 'home'}, {'$set': {'hwb_value': 20}})
        return save(mongo, updates)

    with monkeypatch.context() as patch:
        patch.setattr(MongoDBHandler, 'backfill_profile_scores', before_write)
        stats = backfill.run_backfill()
    assert stats['conflicts'] == 1 and stats['updated'] == 0
    assert 'scores' not in homes.find_one()
    assert backfill.run_backfill()['updated'] == 1
    assert homes.find_one()['scores']['eco_conscious'] == 25


@pytest.mark.integration
def test_newer_certificate_repairs_only_affected_scores(homes):
    homes.insert_one({'scores': dict.fromkeys(PROFILE_NAMES, 0), 'scores_version': SCORES_VERSION,
                      'scores_updated_at': 1700000000, 'floor_level': 4})
    homes.update_one({}, {'$set': {'hwb_checked_at': 1750000000, 'hwb_class_verified': True, 'hwb_value': 20}})
    assert backfill.run_backfill()['updated'] == 1
    scores = homes.find_one()['scores']
    assert scores['eco_conscious'] == 29 and scores['bank_loan_ready'] == 13.8
    assert scores['urban_professional'] == 0  # No HWB weight, preserve the original score.
    assert backfill.run_backfill()['updated'] == 0


def test_single_profile_does_not_certify_an_incomplete_set():
    patch = backfill.repair_fields({'hwb_value': 20}, 'eco_conscious')
    assert patch == {'scores': {'eco_conscious': 25}}
    assert backfill.repair_fields(patch, 'eco_conscious') is None
