"""Recheck legacy purchase ads without renewing market observations."""
import json
import os
import sys
import time
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import Mock
from uuid import uuid4

import pytest
import requests

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from Integration.mongodb_handler import MongoDBHandler

WH = 'https://www.willhaben.at/iad/immobilien/d/eigentumswohnung/wien/wien-1230-liesing/wohnung-12345/'
IK = 'https://www.dibeo.at/expose/12345'
DS = 'https://immobilien.derstandard.at/detail/12345'


def page(url, body='', code=200, location=''):
    return SimpleNamespace(url=url, status_code=code, headers={'Location': location},
                           content=('<meta charset="utf-8"><h1>Wohnung</h1>' + body).encode())


def advert(grade='B', status='active', code='12345', number='24.8'):
    fields = {'ENERGY_FGEE_CLASS': 'A+', 'ENERGY_HWB': number}
    if grade:
        fields['ENERGY_HWB_CLASS'] = grade
    ad = {'id': code, 'advertStatus': {'id': status}, 'attributes': {'attribute': [
        {'name': name, 'values': [value]} for name, value in fields.items()]}}
    data = json.dumps({'props': {'pageProps': {'advertDetails': ad}}})
    return f'<script id="__NEXT_DATA__">{data}</script>'


@pytest.fixture
def mongo():
    from pymongo import MongoClient
    uri = os.getenv('MONGODB_URI', '')
    if not uri.startswith(('mongodb://localhost:', 'mongodb://127.0.0.1:')):
        pytest.skip('Requires local MongoDB')
    with MongoClient(uri) as client:
        handler = object.__new__(MongoDBHandler)
        handler.collection = client.immo_ci['hwb_' + uuid4().hex]
        try:
            yield handler
        finally:
            handler.collection.drop()


@pytest.mark.integration
def test_old_ad_becomes_searchable_once_without_mutating_price_history_or_notifications(mongo):
    original = dict(source_enum='willhaben', url=WH, processed_at=time.time()-345600,
                    energy_class='A+', hwb_value=99, price_total=369000, area_m2=73.57,
                    price_history=[{'price_total': 380000}], sent_to_telegram=True,
                    listing_status='active', telegram_delivery={'vienna': {'state': 'sent'}})
    mongo.collection.insert_one(original)
    for i, patch in enumerate([{'listing_status': 'taken'}, {'url_is_valid': False},
                               {'is_genossenschaft': True}, {'coop_kind': 'private_transfer'},
                               {'hwb_class_verified': True}, {'hwb_class_verified': False},
                               {'title': 'Zwangsversteigerung'}]):
        mongo.collection.insert_one({'source_enum': 'willhaben', 'url': WH.replace('12345', str(i)), **patch})
    rows = mongo.legacy_hwb_snapshots('willhaben', 20)
    assert len(rows) == 1
    from backfill_hwb import refresh
    session = Mock()
    session.get.return_value = page(WH, advert())
    assert refresh(mongo, session, 'willhaben')['verified'] == 1
    assert mongo.collection.find_one({'url': WH}) == original
    assert refresh(mongo, session, 'willhaben', apply=True)['updated'] == 1
    saved = mongo.collection.find_one({'url': WH})
    assert saved.pop('hwb_checked_at')
    assert saved == {**original, 'hwb_class_verified': True, 'energy_class': 'B', 'hwb_value': 24.8}
    assert refresh(mongo, session, 'willhaben', apply=True)['checked'] == 0
    assert session.get.call_count == 2


@pytest.mark.integration
@pytest.mark.parametrize('change', [{'listing_status': 'taken'}, {'processed_at': 2},
                                    {'hwb_value': 90}, {'energy_class': 'G'}, {'url': IK},
                                    {'hwb_class_verified': True}, {'url_is_valid': False}])
def test_concurrent_updates_win(change, mongo):
    from backfill_hwb import refresh
    doc = dict(url=WH, source='willhaben', processed_at=1)
    mongo.collection.insert_one(doc)
    def competing(*args, **kwargs):
        mongo.collection.update_one({'url': WH}, {'$set': change})
        return page(WH, advert())
    session = Mock()
    session.get.side_effect = competing
    assert refresh(mongo, session, 'willhaben', apply=True)['changed'] == 1
    assert mongo.collection.find_one({}) == {**doc, **change}


@pytest.mark.integration
def test_unconfirmed_number_stays_hidden_and_failed_checks_do_not_starve_queue(mongo):
    from backfill_hwb import refresh
    other = WH.replace('12345', '54321')
    for url in [WH, other]:
        mongo.collection.insert_one(dict(url=url, source_enum='willhaben', energy_class='A'))
    session = Mock()
    session.get.side_effect = [requests.Timeout(), page(other, advert(grade=None, code='54321'))]
    assert refresh(mongo, session, 'willhaben', apply=True, limit=1)['retry'] == 1
    assert refresh(mongo, session, 'willhaben', apply=True, limit=1)['ungraded'] == 1
    assert mongo.collection.find_one({'url': WH}).get('hwb_class_verified') is None
    assert mongo.collection.find_one({'url': other})['hwb_class_verified'] is False
    assert mongo.collection.find_one({'url': other})['energy_class'] == 'A'
    assert mongo.legacy_hwb_snapshots('willhaben', 20) == []


@pytest.mark.parametrize('body', [advert(status='sold'), advert(status='reserved'), advert(code='99'),
                                   advert(grade=None), advert(grade='A+++'), advert(grade='B', number='157'),
                                   advert() + '<p>Objekt nicht mehr verfügbar</p>',
                                   advert() + '<div><span data-testid="energy-pass-attribute-label-1">HWB Energieklasse:</span>C</div>'])
def test_never_promote_bad_or_unrelated_evidence(body):
    from backfill_hwb import inspect_ad
    session = Mock()
    session.get.return_value = page(WH, body)
    assert inspect_ad(session, 'willhaben', WH)[1] is None


@pytest.mark.parametrize('reading', [24.8, None])
def test_new_parser_grade_without_a_known_limit_stays_ungraded(monkeypatch, reading):
    import backfill_hwb
    from Application.scraping.energy_certificate import Certificate
    # Simulate the publisher parser learning a new scale before the search filter does.
    monkeypatch.setattr(backfill_hwb, 'advertised_energy', Mock(return_value=Certificate('A+++', reading, None)))
    session = Mock()
    session.get.return_value = page(WH, advert())
    assert backfill_hwb.inspect_ad(session, 'willhaben', WH) == ('ungraded', None)


@pytest.mark.parametrize('url', [None, WH.replace('www.', 'www.evil.'), WH.replace('eigentumswohnung', 'mietwohnungen'),
                                 WH.replace('willhaben.at/', 'willhaben.at@localhost/'), IK, 'http://localhost/'])
def test_reject_unsupported_sources_before_network(url):
    from backfill_hwb import inspect_ad
    session = Mock()
    assert inspect_ad(session, 'willhaben', url)[1] is None
    session.get.assert_not_called()


def test_legacy_dibeo_path_uses_numeric_canonical_url_and_checks_id():
    from backfill_hwb import inspect_ad
    old = 'https://www.dibeo.at/expose/agent/w-wohnung-kauf/wie/1230/bis50000/12345/acvblr'
    body = (f'<link rel="canonical" href="{IK}"><div class="attribute-value heating-row">HWB Klasse C</div>'
            '<div class="attribute-value heating-row">HWB-Wert 67,9</div>')
    session = Mock()
    session.get.return_value = page(IK, body)
    assert inspect_ad(session, 'immo_kurier', old)[1][:2] == ('C', 67.9)
    session.get.assert_called_once_with(IK, allow_redirects=False, timeout=15)
    session.get.return_value = page(IK, body.replace('12345', '55555'))
    assert inspect_ad(session, 'immo_kurier', IK)[1] is None


def test_derstandard_explicit_hwb_only():
    from backfill_hwb import inspect_ad
    body = (f'<link rel="canonical" href="{DS}"><dl class="sc-metadata">'
            '<div class="sc-metadata-item"><dt class="sc-metadata-label">Heizwärmebedarf (HWB) Klasse</dt>'
            '<dd class="sc-metadata-value">A+</dd></div></dl>')
    session = Mock()
    session.get.return_value = page(DS, body)
    assert inspect_ad(session, 'derstandard', DS)[1][:2] == ('A+', None)
    session.get.return_value = page(DS, body.replace('Heizwärmebedarf (HWB)', 'fGEE'))
    assert inspect_ad(session, 'derstandard', DS)[1] is None
    session.get.return_value = page(DS, body.replace(DS, '  '))
    assert inspect_ad(session, 'derstandard', DS) == ('retry', None)


@pytest.mark.integration
def test_class_only_does_not_clear_a_previous_hwb_reading(mongo):
    from backfill_hwb import refresh
    mongo.collection.insert_one(dict(url=IK, source_enum='immo_kurier', hwb_value=33.2))
    session = Mock()
    session.get.return_value = page(IK, f'<link rel="canonical" href="{IK}">'
                                        '<div class="attribute-value heating-row">HWB Klasse B</div>')
    assert refresh(mongo, session, 'immo_kurier', apply=True)['verified'] == 1
    row = mongo.collection.find_one({'url': IK})
    assert row['hwb_value'] == 33.2 and row['energy_class'] == 'B' and row['hwb_class_verified']


@pytest.mark.parametrize('code', [202, 403, 429])
def test_stop_on_block_without_writing_a_grade_or_touching_other_ads(code):
    from backfill_hwb import refresh
    handler, session = Mock(), Mock()
    handler.legacy_hwb_snapshots.return_value = [{'url': WH}, {'url': WH}]
    session.get.return_value = page(WH, code=code)
    assert refresh(handler, session, 'willhaben', apply=True)['blocked'] == 1
    session.get.assert_called_once()
    handler.record_hwb_check.assert_not_called()


def test_programming_errors_are_not_recorded_as_network_failures(monkeypatch):
    import backfill_hwb
    handler = Mock()
    handler.legacy_hwb_snapshots.return_value = [{'url': WH}]
    monkeypatch.setattr(backfill_hwb, 'advertised_energy', Mock(side_effect=TypeError('bad parser call')))
    session = Mock()
    session.get.return_value = page(WH, advert())
    with pytest.raises(TypeError, match='bad parser call'):
        backfill_hwb.refresh(handler, session, 'willhaben', apply=True)
    handler.record_hwb_check.assert_not_called()


def test_unexpected_advert_status_format_is_not_accepted():
    from backfill_hwb import inspect_ad
    session = Mock()
    session.get.return_value = page(WH, advert().replace('{"id": "active"}', '"active"'))
    assert inspect_ad(session, 'willhaben', WH) == ('retry', None)


@pytest.mark.parametrize('data', ['{', '[]', '{"props": {"pageProps": {"advertDetails": [1]}}}'])
def test_invalid_advert_document_remains_retryable(data):
    from backfill_hwb import inspect_ad
    session = Mock()
    session.get.return_value = page(WH, f'<script id="__NEXT_DATA__">{data}</script>')
    assert inspect_ad(session, 'willhaben', WH) == ('retry', None)


@pytest.mark.integration
def test_filter_rentals_and_projects_before_limiting_and_respect_target_ids(mongo):
    invalid = [WH.replace('eigentumswohnung', 'mietwohnungen'), WH.replace('eigentumswohnung', 'neubauprojekt'),
               WH + '\n']
    for url in invalid:
        mongo.collection.insert_one(dict(url=url, source_enum='willhaben'))
    key = mongo.collection.insert_one(dict(url=WH, source_enum='willhaben')).inserted_id
    assert mongo.legacy_hwb_snapshots('willhaben', 1)[0]['_id'] == key
    assert mongo.legacy_hwb_snapshots('willhaben', 1, []) == []
    assert mongo.legacy_hwb_snapshots('willhaben', 1, [key])[0]['url'] == WH


@pytest.mark.parametrize('target', [IK, WH.replace('12345', '54321'), 'https://other.invalid/', 'https://[broken',
                                    WH + '?fromExpiredAdId=12345'])
def test_redirect_does_not_follow_another_offer_or_expiry(target):
    from backfill_hwb import inspect_ad
    session = Mock()
    session.get.return_value = page(WH, code=302, location=target)
    assert inspect_ad(session, 'willhaben', WH) == ('retry', None)
    session.get.assert_called_once()


def test_same_willhaben_ad_can_change_its_slug():
    from backfill_hwb import inspect_ad
    updated = WH.replace('wohnung-', 'neuer-titel-')
    session = Mock()
    session.get.side_effect = [page(WH, code=301, location=updated), page(updated, advert())]
    assert inspect_ad(session, 'willhaben', WH)[1][:2] == ('B', 24.8)
