import os
import runpy
import sys
import time
from datetime import datetime, timedelta, timezone
from pathlib import Path
from unittest.mock import ANY, MagicMock, call, patch

import pytest
import requests
from bs4 import BeautifulSoup

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / 'Project'))

from Application import main
from Application.cleanup import mark_taken_listings
from Application.profile_scoring import SCORES_VERSION, score_all_profiles
from Application.helpers.listing_validator import filter_valid_listings, validated_detail_url
from Application.scraping.purchase_quality import (
    auction_ad, distinct_purchases, purchase_tenure_fields, removed_redirect, set_advertised_details,
    set_advertised_walk, timestamp_seconds,
)
from Domain.listing import Listing
from Domain.sources import Source
from Integration.mongodb_handler import MongoDBHandler, handle_fingerprint_match, is_valid_listing_data, partial_retry_limit


@pytest.mark.parametrize('value,expected', [('', 3), ('bad', 3), ('-1', 1), ('8', 8), ('100', 20)])
def test_retry_limit_is_configurable_and_bounded(monkeypatch, value, expected):
    monkeypatch.setenv('PARTIAL_RETRIES_PER_SOURCE', value)
    assert partial_retry_limit() == expected


@pytest.mark.parametrize("price,area", [(300000, None), (None, 70), (300000, -70),
                                       (float("nan"), 70), (300000, float("inf"))])
def test_purchase_observation_needs_positive_finite_price_and_area(price, area):
    row = {"price_total": price, "area_m2": area}
    assert not is_valid_listing_data(row, require_purchase_fields=True)[0]
    if price is None or area is None:
        assert is_valid_listing_data(row)[0]  # Legacy partial records remain readable.


@pytest.mark.parametrize("details,eligible", [
    ({"title": "Wohnung in Wien Donaustadt"}, True),
    ({"description": "Altbau mit Balkon"}, True),
    ({"description": "Grundriss auf Anfrage. Besichtigung nach Vereinbarung."}, True),
    ({"description": "Kaufpreis nach Vereinbarung"}, False),
    ({"description": "Kaufpreis wird auf Anfrage mitgeteilt"}, False),
    ({"title": "Kaufpreis nur auf Anfrage"}, False),
    ({"special_features": ["U-Bahn-nah", "Blick auf den Donaukanal"]}, True),
    ({"title": "Donaustadt – Preis auf Anfrage"}, False),
    ({"description": "Preis: NA."}, False),
    ({"special_features": ["Balkon", "Preis n.v."]}, False),
    ({"title": "Price on request"}, False),
    ({"description": "Kaufpreis:\u00a0auf\u00a0Anfrage"}, False),
    ({"special_features": ["Price (TBA)"]}, False),
    ({"price_on_request": True}, False),
])
def test_top5_filters_agree_on_price_disclosure(details, eligible):
    row = dict(bezirk="1220", price_total=360000, area_m2=80, processed_at=time.time(), **details)
    handler = object.__new__(MongoDBHandler)
    handler.client = MagicMock()
    handler.db = MagicMock()
    handler.db.listings.find.return_value = [row]

    assert bool(handler.get_top_listings(exclude_recently_sent=False)) == eligible
    assert bool(filter_valid_listings([row])) == eligible


def test_partial_write_failure_does_not_publish_bad_data_or_block_the_batch(caplog):
    from pymongo.errors import OperationFailure

    handler = object.__new__(MongoDBHandler)
    handler.db = MagicMock()
    handler.collection = handler.db.listings
    handler.metrics_collection = handler.db.validation_metrics
    partials = handler.db['partial_purchases']
    partials.update_one.side_effect = OperationFailure('read-only')
    partial = Listing('https://fixture.invalid/partial', Source.WILLHABEN, price_total=240000)
    other = Listing('https://fixture.invalid/complete', Source.WILLHABEN, price_total=245000, area_m2=70)
    assert not handler.insert_listing(vars(partial))
    handler.collection.insert_one.assert_not_called()
    assert [ad for ad in (partial, other) if main.ready_for_inventory(ad, handler)] == [other]
    partials.update_one.assert_called_once()
    assert 'Could not stage partial purchase' in caplog.text


@pytest.mark.parametrize('case', ['unrelated', 'auction', 'withdrawn', 'partial', 'outside criteria', 'timeout'])
def test_retry_keeps_existing_results_and_excludes_unverified_ads(case):
    scraper = MagicMock()
    existing = Listing('https://www.dibeo.at/expose/1', Source.IMMO_KURIER)
    results = [existing]
    url = {'unrelated': 'https://other.invalid/expose/1',
           'auction': 'https://www.dibeo.at/expose/asyndrom/2'}.get(case, 'https://www.dibeo.at/expose/2')
    scraper.mongo.claim_partial_purchases.return_value = [url]
    ad = Listing(url, Source.IMMO_KURIER, price_total=235000, area_m2=70, processed_at=time.time())
    if case != 'withdrawn':
        ad.validated_url = url
    if case == 'partial':
        ad.price_total = None
    if case == 'timeout':
        scraper.scrape_single_listing.side_effect = requests.Timeout()
    scraper.scrape_single_listing.return_value = ad
    scraper.meets_criteria.return_value = case != 'outside criteria'
    with patch.object(main, 'smart_sleep'):
        main.retry_partial_purchases(scraper, 'immo_kurier', results)
    assert results == [existing]
    scraper.mongo.claim_partial_purchases.assert_called_once_with('immo_kurier', [existing.url])
    assert scraper.scrape_single_listing.call_count == int(case not in ('unrelated', 'auction'))


@pytest.mark.parametrize("taken,observed,expected", [
    (datetime(2026, 1, 1), 1767225599000, False),
    (1767225600000, 1767225601, True),
    (1767225600, datetime(2026, 1, 1, 0, 0, 1), True),
    ("2026-01-01T01:00:00+01:00", 1767225600, False),
    (datetime(2026, 1, 1, tzinfo=timezone.utc), 1767225600000, False),
    (1767225600, float('nan'), False),
    ("unknown", 1767225601, False),
    (None, None, False),
])
def test_reactivation_requires_a_later_observation(taken, observed, expected):
    ad = Listing('https://fixture.invalid/home', Source.IMMO_KURIER, processed_at=observed)
    ad.validated_url = ad.url
    with patch.object(main, 'validate_url') as validate:
        assert main.can_reactivate({'taken_at': taken}, ad) is expected
        validate.assert_not_called()


def test_reactivation_is_bound_to_the_checked_detail_url():
    ad = Listing('https://fixture.invalid/one', Source.IMMO_KURIER, processed_at=time.time())
    with patch.object(main, 'validate_url') as validate:
        assert not main.can_reactivate({}, ad)
        ad.validated_url = ad.url
        ad.url = 'https://fixture.invalid/two'
        assert not main.can_reactivate({}, ad)
        validate.assert_not_called()


def test_validate_scraped_detail_without_refetching():
    url = 'https://www.dibeo.at/expose/123'
    page = BeautifulSoup('<title>3-Zimmer-Wohnung in Wien</title><script>id=404</script>', 'html.parser')
    with patch('requests.sessions.Session.request') as fetch:
        assert validated_detail_url(url, page) == url
        assert validated_detail_url(url, page, status_code=202) is None
        assert validated_detail_url(url, page, final_url=url + '/?utm_source=news') == url
        assert validated_detail_url(url, page, final_url=url.replace('https:', 'http:')) is None
        original = url.replace('https:', 'http:')
        assert validated_detail_url(original, page, final_url=url) == original
        assert validated_detail_url(url, page, final_url=url + '4') is None
        assert validated_detail_url(url, page, final_url='https://other.invalid/expose/123') is None
        assert validated_detail_url(url, page, final_url='https://www.dibeo.at/a/seller?entityRemoved=1') is None
        notice = BeautifulSoup('<title>3-Zimmer-Wohnung</title><p>Diese Anzeige wurde entfernt</p>', 'html.parser')
        assert validated_detail_url(url, notice) is None
        for heading in ['404', 'Anzeige wurde entfernt', 'Objekt nicht mehr verfügbar']:
            removed = BeautifulSoup(f'<h1>{heading}</h1>', 'html.parser')
            assert validated_detail_url(url, removed) is None
        fetch.assert_not_called()


def test_daily_cooldown_excludes_incomplete_expired_and_future_purchases():
    handler = object.__new__(MongoDBHandler)
    handler.collection = MagicMock()
    url = 'https://fixture.invalid/ad'
    now = time.time()
    row = {'url': url, 'price_total': 259000, 'processed_at': now}
    handler.collection.find.return_value = [row]
    assert not handler.recently_scraped(url)
    row['area_m2'] = 85
    for stamp in (now, now * 1000, datetime.fromtimestamp(now, timezone.utc)):
        row['processed_at'] = stamp
        assert handler.recently_scraped(url)
    for stamp in ((now - 7 * 86400) * 1000, now + 86400, None):
        row['processed_at'] = stamp
        assert not handler.recently_scraped(url)


@pytest.mark.parametrize('stamp', [1767225600, 1767225600000, 1767225600000000, 1767225600000000000])
def test_epoch_precision_preserves_the_order_of_withdrawals_and_observations(stamp):
    assert timestamp_seconds(stamp) == 1767225600
    ad = Listing('https://fixture.invalid/home', Source.IMMO_KURIER, processed_at=stamp)
    ad.validated_url = ad.url
    assert not main.can_reactivate({'taken_at': 1767225601}, ad)
    assert main.can_reactivate({'taken_at': 1767225599}, ad)


@pytest.mark.parametrize('stamp', ['malformed', time.time() + 86400, float('inf'), 10**1000],
                         ids=['malformed', 'future', 'infinite', 'oversized'])
def test_bad_dates_are_staged_for_retry_without_making_an_ad_fresh(stamp):
    handler = MagicMock()
    ad = Listing('https://fixture.invalid/home', Source.IMMO_KURIER, processed_at=stamp,
                 price_total=240000, area_m2=70)
    ad.validated_url = ad.url
    assert not main.ready_for_inventory(ad, handler)
    handler.save_partial_purchase.assert_called_once_with(vars(ad), 'invalid processed_at')
    assert not main.can_reactivate({'taken_at': 1767225600}, ad)


@pytest.mark.parametrize('scale', [1_000_000, 1_000_000_000])
def test_both_purchase_write_paths_store_high_precision_as_seconds(scale):
    handler = object.__new__(MongoDBHandler)
    handler.collection = MagicMock()
    handler.collection.find_one.return_value = None
    processed = 1767225600 * scale + scale // 2
    ad = Listing('https://fixture.invalid/high-precision', Source.IMMO_KURIER, processed_at=processed,
                 price_total=240000, area_m2=70)
    assert handler.insert_listing(vars(ad))
    assert handler.collection.insert_one.call_args.args[0]['processed_at'] == 1767225600.5
    with patch('Integration.mongodb_handler.MongoDBHandler') as writer, \
            patch.object(main, 'geocode_listing', return_value={'coordinate_source': 'none'}):
        target = writer.return_value.collection
        target.find_one.return_value = None
        assert main.save_listings_to_mongodb([ad], 'mongodb://fake/') == 1
        assert target.insert_one.call_args.args[0]['processed_at'] == 1767225600.5
    assert ad.processed_at == processed


def test_relisted_unit_with_millisecond_withdrawal_keeps_history():
    taken = int((time.time() - 3 * 86400 - 60) * 1000)
    update = handle_fingerprint_match({'taken_at': taken, 'listing_status': 'taken', 'price_total': 250000},
                                      {'price_total': 240000}, reactivate=True)
    assert update['relist_events'][0]['days_off_market'] == 3
    assert update['relist_events'][0]['delisted_at'] == taken
    recorded_at = update['price_history'][0]['recorded_at']
    assert recorded_at.tzinfo is timezone.utc
    assert update['relist_events'][0]['republished_at'] == recorded_at


@pytest.mark.parametrize('box', ['data-testid="contact-box-price-box"', 'class="price-box"'])
def test_relisted_home_can_withdraw_and_then_publish_its_asking_price(box):
    from types import SimpleNamespace
    from Application.scraping.willhaben_scraper import WillhabenScraper

    home = dict(price_total=360000, price_per_m2=4500, area_m2=80, listing_status='taken',
                estimated_down_pct=32, estimated_equity_eur=115200)
    change = handle_fingerprint_match(home, dict(price_total=None, price_on_request=True), reactivate=True)
    home.update(change)
    assert home['price_total'] is None and home['price_per_m2'] is None and home['price_on_request']
    assert home['estimated_down_pct'] is home['estimated_equity_eur'] is None
    assert home['relist_events'][-1]['price_at_relist'] is None
    assert home['price_history'][0]['price_total'] == 360000

    url = 'https://www.willhaben.at/iad/immobilien/d/eigentumswohnung/wien/wohnung-123/'
    body = ('<meta charset="utf-8"><h1>Wohnung in Wien</h1><p>80 m²</p>'
            f'<div {box}><span>Kaufpreis</span><span>€ 344.000</span></div>')
    scraper = WillhabenScraper(config={'criteria': {}}, mongo=MagicMock())
    scraper._fetch_with_retry = lambda _: SimpleNamespace(status_code=200, url=url, content=body.encode())
    ad = scraper.scrape_single_listing(url)
    home.update(handle_fingerprint_match(home, vars(ad)))
    assert home['price_total'] == 344000 and home['price_per_m2'] == 4300 and not home['price_on_request']
    assert home['estimated_equity_eur'] == ad.estimated_equity_eur > 0
    assert home['estimated_down_pct'] == ad.estimated_down_pct > 0
    assert home['estimated_down_pct_kimv'] == ad.estimated_down_pct_kimv > 0
    assert len(home['price_history']) == 2
    assert home['price_history'][-1] == {'price_total': None, 'price_on_request': True, 'recorded_at': ANY}


def test_repost_order_uses_time_instead_of_storage_format():
    rows = [
        {'url': 'https://fixture.invalid/repost', 'processed_at': 1767225600000},
        {'url': 'https://fixture.invalid/repost', 'processed_at': datetime(2026, 1, 1, 0, 0, 1)},
        {'url': 'https://fixture.invalid/unknown'},
        {'url': 'https://fixture.invalid/invalid', 'processed_at': 'invalid'},
        {'url': 'https://fixture.invalid/repost', 'processed_at': time.time() + 86400},
    ]
    assert [row['processed_at'] for row in distinct_purchases(rows)] == [rows[1]['processed_at']]


@pytest.mark.parametrize('title,minutes', [
    ('U-Bahn in 3 Gehminuten, Lift', 3),
    ('U1 in ca. 5 Minuten zu Fuß', 5),
    ('7 Gehminuten zur U-Bahn', 7),
    ('3 Gehminuten zum Bus, U4 in 4 Fahrminuten', None),
    ('U2 in der Nähe', None),
    ('Schule in 5 Gehminuten', None),
])
def test_walk_requires_advertised_pedestrian_evidence(title, minutes):
    ad = Listing('https://example.org/a', Source.IMMO_KURIER, bezirk='1020', ubahn_walk_minutes=5)
    assert main.normalize_listing_schema(ad).ubahn_walk_minutes is None
    set_advertised_walk(ad, title)
    assert main.normalize_listing_schema(ad).ubahn_walk_minutes == minutes
    assert ad.ubahn_walk_source == ('listing' if minutes else None)


def test_advertised_details_ignore_related_ads():
    soup = BeautifulSoup('<div itemprop="description">Pachtgrund. U2 in 8 Gehminuten</div>'
                         '<aside>Unbefristet vermietet. U1 in 2 Gehminuten</aside>', 'html.parser')
    ad = Listing('https://example.org/a', Source.IMMO_KURIER)
    set_advertised_details(ad, soup)
    assert ad.purchase_description == 'Pachtgrund. U2 in 8 Gehminuten'
    assert ad.description is None
    assert ad.ubahn_walk_minutes == 8


def test_missing_ad_body_keeps_tenure_without_reviving_old_commission_claims():
    existing = {'description': 'Provisionsfrei! Unbefristet vermietet.'}
    incoming = {'purchase_description': '  ', 'description': None}
    fallback = purchase_tenure_fields(existing, incoming)
    assert fallback['purchase_description'] == existing['description']
    assert 'description' not in fallback
    # Willhaben supplies the next ad body in description instead.
    assert purchase_tenure_fields(fallback, {'description': 'Bestandsfrei'})['purchase_description'] is None


def test_new_purchase_details_replace_previous_tenure_evidence():
    previous = dict(purchase_description='Pachtgrund', special_features=['Baurecht'],
                    availability_status='rented_unbefristet')
    fresh = dict(purchase_description='Eigengrund', special_features=['Balkon'], available_from='Sofort')
    assert purchase_tenure_fields(previous, fresh) == {**fresh, 'availability_status': None}
    assert purchase_tenure_fields(fresh, {'availability_status': 'vacant'})['available_from'] is None


@pytest.mark.parametrize('fields,expected', [
    ({}, ['Baurecht']), ({'special_features': None}, ['Baurecht']), ({'special_features': []}, []),
])
def test_derstandard_only_clears_features_when_source_returns_empty_list(fields, expected):
    scraper = object.__new__(main.DerStandardScraper)
    scraper.use_selenium = False
    scraper._get_page_with_requests = MagicMock(return_value='<h1>Wohnung in Wien</h1>')
    scraper.extract_property_data_from_json = MagicMock(return_value={
        'title': 'Wohnung', 'bezirk': '1100', 'rooms': 2, 'price_total': 220000, 'area_m2': 60, **fields,
    })
    ad = scraper.scrape_single_listing('https://immobilien.derstandard.at/detail/15300000')
    assert ad is not None
    previous = {'special_features': ['Baurecht']}
    assert purchase_tenure_fields(previous, vars(ad))['special_features'] == expected


def test_top_picks_filter_auctions_and_keep_separate_units():
    flat = dict(title="Apartment", area_m2=75, rooms=3, bezirk="1100", address="Weg 1",
                unit_number="7", price_total=250000, ubahn_walk_minutes=4)
    rows = [dict(flat, processed_at=1), dict(flat, processed_at=2, price_total=245000),
            dict(flat, processed_at=1, unit_number="8"), dict(flat, processed_at=1, title="Versteigerung"),
            dict(flat, processed_at=1, is_genossenschaft=True)]
    picks = list(distinct_purchases(rows))
    assert [row["price_total"] for row in picks] == [245000, 250000]
    assert all(row["ubahn_walk_minutes"] is None for row in picks)
    assert all(row["ubahn_walk_minutes"] == 4 for row in rows)


def test_ordinary_auction_title_and_removed_dibeo_redirect():
    assert auction_ad('https://www.dibeo.at/expose/123zwangsversteigerung/123', 'Altbau')
    assert auction_ad('https://www.dibeo.at/expose/asyndrom/123', 'Altbau')
    assert auction_ad('https://example.org', 'BIETERVERFAHREN! Altbau')
    assert not auction_ad('https://www.dibeo.at/expose/123', 'Altbau')
    assert not removed_redirect('https://example.org/?entityRemoved=1')
    mongo = MagicMock()
    mongo.active_listing_snapshots.return_value = [{'url': 'https://www.dibeo.at/expose/123'}]
    with patch('Application.cleanup.requests.Session.head', side_effect=[
        requests.Timeout(), MagicMock(status_code=503),
        MagicMock(status_code=200, url='https://www.dibeo.at/a/seller/a?entityRemoved=1'),
    ]):
        for expected in [0, 0, 1]:
            assert mark_taken_listings(mongo)['newly_taken'] == expected
    mongo.mark_listing_taken.assert_called_once_with('https://www.dibeo.at/expose/123', checked_at=ANY, expected_processed_at=None)


def test_missed_schedule_guard():
    guard = runpy.run_path(str(ROOT / '.github/scripts/refresh-guard.py'))
    now = datetime.now(timezone.utc)
    def run(hours, status='completed', conclusion='success'):
        return {'conclusion': conclusion, 'status': status, 'createdAt': (now - timedelta(hours=hours)).isoformat()}

    assert guard['overdue']([], 12, now)
    assert guard['overdue']([run(13)], 12, now)
    assert not guard['overdue']([run(11)], 12, now)
    assert not guard['overdue']([run(1, 'in_progress')], 26, now)
    assert guard['overdue']([run(27, 'in_progress')], 26, now)
    assert guard['overdue']([run(1, 'queued'), run(27, 'in_progress')], 26, now)
    assert not guard['overdue']([run(1, 'queued'), run(10)], 26, now)
    assert guard['overdue']([run(3, conclusion='failure'), run(13)], 12, now)
    assert not guard['overdue']([run(3, conclusion='failure'), run(6)], 12, now)
    assert not guard['overdue']([run(1, conclusion='failure')], 12, now)
    with patch('subprocess.check_output', side_effect=[b'active', b'[]'] * 4), patch('subprocess.run') as dispatch:
        guard['check']('example/repo', 'main', dry_run=True)
        dispatch.assert_not_called()
        guard['check']('example/repo', 'main')
        assert dispatch.call_count == 2
        assert 'recovery=true' in dispatch.call_args_list[0].args[0]
        assert 'daily-revalidation.yml' in dispatch.call_args_list[1].args[0]


def test_recovery_respects_manually_disabled_workflow():
    guard = runpy.run_path(str(ROOT / '.github/scripts/refresh-guard.py'))

    def output(command, **kwargs):
        if command[1] == 'api':
            return b'disabled_manually\n' if command[2].endswith('/scrapeJob.yml') else b'active\n'
        return b'[]'  # Both schedules would otherwise be overdue.

    with patch('subprocess.check_output', side_effect=output), patch('subprocess.run') as dispatch:
        guard['check']('example/repo', 'main')
        dispatch.assert_called_once()
        assert 'daily-revalidation.yml' in dispatch.call_args.args[0]


def test_stalled_workflow_with_queued_replacement_reports_and_retries(capsys):
    import json
    guard = runpy.run_path(str(ROOT / '.github/scripts/refresh-guard.py'))
    now = datetime.now(timezone.utc)
    def run(hours, status):
        return {'status': status, 'conclusion': None, 'createdAt': (now - timedelta(hours=hours)).isoformat()}

    def runs(age):
        return json.dumps([run(age, 'queued'), run(27, 'in_progress')]).encode()

    with patch('subprocess.check_output', side_effect=[b'active', runs(1)] * 2 + [b'active', runs(3)] * 2), \
         patch('subprocess.run') as dispatch:
        guard['check']('example/repo', 'main')
        assert capsys.readouterr().out.count('::warning::') == 2
        dispatch.assert_not_called()
        guard['check']('example/repo', 'main')
        assert dispatch.call_count == 2


def test_scheduled_refresh_does_not_report_success_when_offline(monkeypatch):
    monkeypatch.setattr(sys, 'argv', ['run.py', '--require-fresh-purchases'])
    with patch.object(main, 'load_config', return_value={'mongodb_uri': 'mongodb://fake/'}), \
         patch.object(main, 'MongoDBHandler', return_value=MagicMock(collection=None)):
        with pytest.raises(RuntimeError, match='MongoDB'):
            main.main()


def test_recovery_skips_integrations_and_fails_if_inventory_still_stale(monkeypatch):
    monkeypatch.setattr(sys, 'argv', ['run.py', '--purchase-refresh', '--skip-images', '--sources', 'willhaben,immo_kurier,derstandard'])
    fake = MagicMock()
    fake.has_purchase_observation.return_value = False
    fake.add_purchase_failure.return_value = 1
    with patch.object(main, 'load_config', return_value={'mongodb_uri': 'mongodb://fake/'}), \
         patch.object(main, 'MongoDBHandler', return_value=fake), \
         patch.object(main.TelegramBot, 'test_connection') as probe, \
         patch.object(main, 'deep_cleanup_database') as cleanup, \
         patch.object(main, 'scrape_willhaben', return_value=([], 'willhaben')), \
         patch.object(main, 'scrape_immo_kurier', return_value=([], 'immo_kurier')), \
         patch.object(main, 'scrape_derstandard', return_value=([], 'derstandard')), \
         patch.object(main, 'scrape_genossenschaft') as coops, \
         patch.object(main, 'revalidate_scraped_source') as sweep:
        with pytest.raises(RuntimeError, match='Incomplete purchase coverage: willhaben'):
            main.main()
        fake.collection.insert_one.assert_not_called()
        for unused in [probe, cleanup, coops, sweep]:
            unused.assert_not_called()


def scan(monkeypatch, fake, *flags, available=True, sources='willhaben,immo_kurier'):
    """Run main() offline: Willhaben returns nothing, Kurier three ads. The save step inserts the first,
    updates the second and skips the third, which is withdrawn with no verified return."""
    ads = [Listing(f'https://www.dibeo.at/expose/{n}', Source.IMMO_KURIER, price_total=230000, area_m2=59)
           for n in (1, 2, 3)]
    stored = {ads[1].url: {'_id': 2, 'url': ads[1].url}, ads[2].url: {'_id': 3, 'listing_status': 'taken'}}
    fake.collection.find_one.side_effect = lambda query, *_: stored.get(query.get('url'))
    monkeypatch.setattr(sys, 'argv', ['run.py', '--sources', sources, *flags])
    monkeypatch.delenv('TELEGRAM_DEV_BOT_TOKEN', raising=False)
    with patch.object(main, 'load_config', return_value={'mongodb_uri': 'mongodb://fake/'}), \
         patch.object(main, 'MongoDBHandler', return_value=fake), \
         patch('Integration.mongodb_handler.MongoDBHandler', return_value=fake), \
         patch.object(main, 'geocode_listing'), \
         patch.object(main, 'scrape_willhaben', return_value=([], 'willhaben', available)), \
         patch.object(main, 'scrape_immo_kurier', return_value=(ads, 'immo_kurier', True)):
        main.main()


def test_successful_hourly_scan_stores_one_record(monkeypatch):
    fake = MagicMock()
    fake.has_purchase_observation.return_value = True
    scan(monkeypatch, fake, '--purchase-refresh', '--quick-scan')
    (record,), _ = fake.record_scan_run.call_args
    fake.record_scan_run.assert_called_once()
    fake.assert_has_calls([call.record_scan_run(ANY), call.close()])
    assert timezone.utc == record['started_at'].tzinfo and record.pop('started_at') <= record.pop('finished_at')
    assert record == {
        'kind': 'hourly', 'ok': True, 'error': None, 'new': 1, 'updated': 1,
        'publishers': {'willhaben': {'returned': 0, 'saved': 0, 'healthy': True},
                       'immo_kurier': {'returned': 3, 'saved': 2, 'healthy': True}},
    }


def test_scan_that_fails_run_health_stores_the_error_and_still_raises(monkeypatch):
    fake = MagicMock()
    fake.has_purchase_observation.return_value = False
    fake.add_purchase_failure.return_value = 1
    with pytest.raises(RuntimeError, match='Incomplete purchase coverage: willhaben'):
        scan(monkeypatch, fake, '--purchase-refresh')
    (record,), _ = fake.record_scan_run.call_args
    fake.record_scan_run.assert_called_once()
    assert (record['kind'], record['ok'], record['error']) == ('full', False, 'Incomplete purchase coverage: willhaben')
    assert record['publishers'] == {'willhaben': {'returned': 0, 'saved': 0, 'healthy': False},
                                    'immo_kurier': {'returned': 3, 'saved': 2, 'healthy': False}}


def test_scan_without_the_coverage_check_records_each_scraper_s_own_health(monkeypatch):
    fake = MagicMock()
    scan(monkeypatch, fake, '--quick-scan', available=False)
    (record,), _ = fake.record_scan_run.call_args
    fake.has_purchase_observation.assert_not_called()
    assert record['ok'] and record['publishers'] == {'willhaben': {'returned': 0, 'saved': 0, 'healthy': False},
                                                     'immo_kurier': {'returned': 3, 'saved': 2, 'healthy': True}}


def test_save_that_fails_after_a_write_still_records_that_write(monkeypatch):
    fake = MagicMock()
    fake.collection.replace_one.side_effect = OSError('connection lost')
    with pytest.raises(RuntimeError, match='^Could not save listings to MongoDB$'):
        scan(monkeypatch, fake, '--quick-scan')
    (record,), _ = fake.record_scan_run.call_args
    assert (record['ok'], record['error']) == (False, 'Could not save listings to MongoDB')
    assert (record['new'], record['updated']) == (1, 0)
    assert record['publishers']['immo_kurier'] == {'returned': 3, 'saved': 1, 'healthy': True}


def test_scraper_that_reports_no_availability_is_recorded_as_unknown(monkeypatch):
    fake = MagicMock()
    with patch.object(main, 'scrape_all_genossenschaft', side_effect=RuntimeError('site down')), \
         patch.object(main, 'revalidate_scraped_source'):
        scan(monkeypatch, fake, sources='immo_kurier,genossenschaft')
    (record,), _ = fake.record_scan_run.call_args
    assert record['publishers'] == {'immo_kurier': {'returned': 3, 'saved': 2, 'healthy': True},
                                    'genossenschaft': {'returned': 0, 'saved': 0, 'healthy': None}}


def test_failed_record_write_does_not_fail_the_scan(monkeypatch, caplog):
    fake = MagicMock()
    fake.has_purchase_observation.return_value = True
    fake.record_scan_run.side_effect = RuntimeError('database down')
    scan(monkeypatch, fake, '--purchase-refresh', '--quick-scan')
    assert 'Could not record the scan run' in caplog.text
    fake.assert_has_calls([call.record_scan_run(ANY), call.close()])


@pytest.fixture
def purchase_writer(monkeypatch):
    from uuid import uuid4

    uri = os.getenv('MONGODB_URI', '')
    if not uri.startswith(('mongodb://localhost:', 'mongodb://127.0.0.1:')):
        pytest.skip('Requires local MongoDB')
    database = 'immo_ci_scores_' + uuid4().hex

    # Both the scheduled writer and bulk importer open their own connection.
    def connect(**kwargs):
        return MongoDBHandler(uri=uri, db_name=database, maintain_indexes=False)

    monkeypatch.setattr('Integration.mongodb_handler.MongoDBHandler', connect)
    writer = connect()
    writer.collection.create_index('url', unique=True)
    try:
        yield writer
    finally:
        writer.client.drop_database(database)
        writer.close()


@pytest.mark.integration
@pytest.mark.parametrize('save', ['pipeline', 'insert_listing', 'upsert_listing_with_history', 'bulk'])
@pytest.mark.parametrize('price', [None, 480000], ids=['price_on_request', 'priced'])
def test_new_purchases_are_scored_before_publication_and_survive_cleanup(save, price, purchase_writer):
    from Application.cleanup import clean_stale_or_broken_listings

    ad = Listing('https://fixture.invalid/new', Source.WILLHABEN, title='New home', bezirk='1010',
                 price_total=price, price_on_request=price is None, area_m2=80, rooms=3,
                 ubahn_walk_minutes=1, score=14, processed_at=time.time() - 60)
    if save == 'pipeline':
        assert main.save_listings_to_mongodb([ad], raise_on_error=True) == 1
    elif save == 'bulk':
        assert MongoDBHandler.save_listings_to_mongodb([ad]) == 1
    else:
        assert getattr(purchase_writer, save)(dict(vars(ad), scores={'default': 99}, scores_version=1))
    saved = purchase_writer.collection.find_one({'url': ad.url})
    assert saved['source_enum'] == ad.source.value and saved['score'] == 14
    assert saved['price_per_m2'] == (None if price is None else 6000)
    assert saved['bezirk_score'] == 1 and saved['school_walk_minutes'] == 5 and saved['ubahn_walk_minutes'] is None
    assert saved['scores'] == score_all_profiles(saved) and len(saved['scores']) == 10
    assert saved['scores_version'] == SCORES_VERSION and saved['scores_updated_at']
    assert purchase_writer.recently_scraped(ad.url)
    assert purchase_writer.has_purchase_observation(ad.processed_at - 1, [ad.url])
    clean_stale_or_broken_listings(purchase_writer, max_age_days=0, verify_urls=False)
    assert purchase_writer.recently_scraped(ad.url)


@pytest.mark.integration
def test_bulk_refresh_rescores_the_saved_facts_with_price_history(purchase_writer):
    ad = Listing('https://fixture.invalid/home', Source.WILLHABEN, title='Home', bezirk='1010',
                 price_total=480000, area_m2=80, rooms=3, floor_level=4, lift_present=False)
    assert MongoDBHandler.save_listings_to_mongodb([ad]) == 1
    saved = purchase_writer.collection.find_one()
    ad.price_total = 320000
    ad.lift_present = True
    assert MongoDBHandler.save_listings_to_mongodb([ad]) == 1
    updated = purchase_writer.collection.find_one({'_id': saved['_id']})
    assert updated['price_history'][0]['price_total'] == 480000
    assert updated['price_per_m2'] == 4000 and updated['lift_present']
    assert updated['scores'] == score_all_profiles(updated)
    for key in ('budget_buyer', 'retiree'):
        assert updated['scores'][key] > saved['scores'][key]

    price_only = Listing(ad.url, ad.source, price_total=300000, area_m2=80)
    assert MongoDBHandler.save_listings_to_mongodb([price_only]) == 1
    refreshed = purchase_writer.collection.find_one({'_id': saved['_id']})
    assert refreshed['lift_present'] and refreshed['floor_level'] == 4 and refreshed['bezirk'] == '1010'
    assert refreshed['scores'] == score_all_profiles({**updated, 'price_per_m2': 3750})


@pytest.mark.integration
def test_failed_profile_queues_retry_without_overwriting_or_blocking_other_homes(purchase_writer, monkeypatch):
    from Application import profile_scoring

    ad = Listing('https://www.dibeo.at/expose/1234', Source.IMMO_KURIER, title='Retry', price_total=240000, area_m2=70)
    other = Listing('https://fixture.invalid/other', Source.WILLHABEN, title='Other', price_total=350000, area_m2=90)
    assert purchase_writer.insert_listing(vars(ad))
    original = purchase_writer.collection.find_one()
    # Only the cached ad is usable on this publisher. Do not count a third outage.
    for _ in range(2):
        purchase_writer.add_purchase_failure('immo_kurier')
    ad.price_total = 210000
    score = profile_scoring.score_apartment_simple

    def fail_one(row, weights):
        if row['url'] == ad.url and weights is profile_scoring.BUYER_PROFILES['retiree']['weights']:
            raise ValueError('example failure')
        return score(row, weights)

    monkeypatch.setattr(profile_scoring, 'score_apartment_simple', fail_one)
    bot = MagicMock(min_score_threshold=40)
    bot.calculate_listing_score.return_value = 80
    scan_client = MongoDBHandler(uri=purchase_writer.uri, db_name=purchase_writer.db.name, maintain_indexes=False)
    with patch.dict(os.environ, {}, clear=True), patch.object(main, 'load_config', return_value={'cleanup': {'enabled': False}}), \
            patch.object(main, 'MongoDBHandler', return_value=scan_client), \
            patch.object(main, 'scrape_willhaben', return_value=([other], 'willhaben')), \
            patch.object(main, 'scrape_immo_kurier', return_value=([ad], 'immo_kurier')), \
            patch.object(main, 'resolve_vienna_telegram_bot', return_value=bot), \
            patch.object(main, 'send_vienna_listings') as send:
        main.main(main.parse_args(['--require-fresh-purchases', '--skip-images', '--sources', 'willhaben,immo_kurier', '--send-to-telegram']))
    send.assert_called_once_with([other], bot, scan_client)
    assert purchase_writer.collection.find_one({'url': ad.url}) == original
    assert len(purchase_writer.collection.find_one({'url': other.url})['scores']) == 10
    retry = purchase_writer.db.partial_purchases.find_one({'url': ad.url})
    assert retry['source_enum'] == 'immo_kurier' and retry['next_retry_at']


@pytest.mark.integration
@pytest.mark.parametrize('flags', [{'is_genossenschaft': True}, {'coop_kind': 'private_transfer'}])
def test_coops_do_not_receive_purchase_scores(purchase_writer, flags):
    row = dict(url='https://fixture.invalid/coop', price_total=750, area_m2=70, coop_source='bautraeger_direct', **flags)
    assert purchase_writer.insert_listing(row)
    saved = purchase_writer.collection.find_one()
    assert 'scores' not in saved and 'scores_version' not in saved


@pytest.mark.integration
def test_scheduled_and_recovery_probes_agree_across_stored_times():
    uri = os.getenv('MONGODB_URI', '')
    if not uri.startswith(('mongodb://localhost:', 'mongodb://127.0.0.1:')):
        pytest.skip('Requires local MongoDB')
    from pymongo import MongoClient
    from uuid import uuid4

    url = 'https://fixture.invalid/' + uuid4().hex
    now = int(time.time()) - 60
    with MongoClient(uri) as client:
        handler = object.__new__(MongoDBHandler)
        handler.collection = client['immo_ci']['formats_' + uuid4().hex]
        try:
            for stamp in (now, now * 1000, now * 10**6, now * 10**9, datetime.fromtimestamp(now, timezone.utc)):
                handler.collection.replace_one({'url': url}, dict(url=url, processed_at=stamp,
                                               price_total=240000, area_m2=80), upsert=True)
                assert handler.recently_scraped(url)
                assert handler.has_purchase_observation(now - 1)
                assert handler.has_purchase_observation(now, [url])
                assert not handler.has_purchase_observation(now + 1, [url])
                assert not handler.has_purchase_observation(now, [url + '/other'])
        finally:
            handler.collection.drop()


@pytest.mark.integration
def test_freshness_probe_rejects_auctions_and_incomplete_rows():
    uri = os.getenv('MONGODB_URI', '')
    if not uri.startswith(('mongodb://localhost:', 'mongodb://127.0.0.1:')):
        pytest.skip('Requires local MongoDB')
    from pymongo import MongoClient
    from uuid import uuid4
    with MongoClient(uri) as client:
        handler = object.__new__(MongoDBHandler)
        handler.collection = client['immo_ci']['quality']
        now = time.time()
        run = uuid4().hex
        row = dict(test_run=run, processed_at=now, price_total=300000, area_m2=70)
        ads = [
            dict(row, url=run + '/expose/asyndrom/123'),
            dict(row, url=run + '/title', title='Versteigerung'),
            dict(row, url=run + '/partial', area_m2=None),
            dict(row, url=run + '/invalid', price_total=10),
        ]
        try:
            handler.collection.insert_many(ads)
            assert not handler.has_purchase_observation(now, [ad['url'] for ad in ads])
        finally:
            handler.collection.delete_many({'test_run': run})


@pytest.mark.integration
def test_unclaimed_partial_purchases_survive_an_outage_and_retry_in_order(monkeypatch):
    monkeypatch.delenv('PARTIAL_RETRIES_PER_SOURCE', raising=False)
    uri = os.getenv('MONGODB_URI', '')
    if not uri.startswith(('mongodb://localhost:', 'mongodb://127.0.0.1:')):
        pytest.skip('Requires local MongoDB')
    from pymongo import MongoClient
    from uuid import uuid4

    urls = ['https://www.dibeo.at/expose/' + uuid4().hex for _ in range(5)]
    with MongoClient(uri) as client:
        handler = object.__new__(MongoDBHandler)
        handler.db = client['immo_ci']
        handler.collection = handler.db.quality
        partials = handler.db.partial_purchases
        try:
            now = datetime.now(timezone.utc)
            for i, url in enumerate(urls):
                ad = Listing(url, Source.IMMO_KURIER, price_total=240000)
                assert not main.ready_for_inventory(ad, handler)
                observed = now - timedelta(days=14-i)
                partials.update_one({'url': url}, {'$set': {'observed_at': observed,
                                                           'next_retry_at': observed + timedelta(days=1)}})
            ttl = [index['key'] for index in partials.index_information().values() if 'expireAfterSeconds' in index]
            assert ttl == [[('resolved_at', 1)]]
            assert not list(handler.claim_partial_purchases('willhaben', []))
            batch = handler.claim_partial_purchases('immo_kurier', [])
            assert next(batch) == urls[0]
            assert partials.count_documents({'url': {'$in': urls}, 'next_retry_at': {'$lte': now}}) == 4
            assert list(batch) == urls[1:3]
            assert list(handler.claim_partial_purchases('immo_kurier', [])) == urls[3:]
            assert not list(handler.claim_partial_purchases('immo_kurier', []))
        finally:
            partials.delete_many({'url': {'$in': urls}})


@pytest.mark.integration
def test_partial_purchase_can_recover_after_leaving_search_results():
    uri = os.getenv('MONGODB_URI', '')
    if not uri.startswith(('mongodb://localhost:', 'mongodb://127.0.0.1:')):
        pytest.skip('Requires local MongoDB')
    from pymongo import MongoClient
    from uuid import uuid4

    url = 'https://www.willhaben.at/iad/immobilien/d/' + uuid4().hex
    ad = Listing(url, Source.WILLHABEN, title='New ad', price_total=240000, processed_at=time.time())
    with MongoClient(uri) as client:
        db = client['immo_ci']
        handler = object.__new__(MongoDBHandler)
        handler.db = db
        handler.collection = db.quality
        partials = db.partial_purchases
        try:
            assert main.save_listings_to_mongodb([ad, ad], uri, 'immo_ci', 'quality') == 0
            assert partials.count_documents({'url': url}) == 1
            failed = partials.find_one({'url': url})
            assert failed['price_total'] == 240000 and failed['area_m2'] is None
            assert failed['source_enum'] == 'willhaben' and failed['reason'] == 'missing price or area'
            assert 'processed_at' not in failed and 'sent_to_telegram' not in failed
            assert 'resolved_at' not in failed
            assert partials.index_information()['resolved_at_1']['expireAfterSeconds'] == 7 * 86400
            assert db.quality.find_one({'url': url}) is None
            assert not handler.recently_scraped(url)
            assert not handler.has_purchase_observation(ad.processed_at, [url])
            scraper = MagicMock(mongo=handler)
            scraper.scrape_search_agent_page.side_effect = lambda *args, **kwargs: []
            updated = Listing(url, Source.WILLHABEN, title='New ad', price_total=235000,
                              area_m2=80, processed_at=time.time())
            updated.validated_url = url
            scraper.scrape_single_listing.side_effect = [requests.Timeout(), updated]
            config = {'willhaben': {'search_url_extra': []}}
            with patch.object(main, 'WillhabenScraper', return_value=scraper), patch.object(main, 'smart_sleep'):
                assert main.scrape_willhaben(config, 1)[0] == []
                scraper.scrape_single_listing.assert_not_called()
                yesterday = datetime.now(timezone.utc) - timedelta(hours=25)
                partials.update_one({'url': url}, {'$set': {'observed_at': yesterday, 'next_retry_at': yesterday}})
                assert not list(handler.claim_partial_purchases('willhaben', [url]))
                partials.update_one({'url': url}, {'$set': {'next_retry_at': yesterday}})
                assert main.scrape_willhaben(config, 1)[0] == []  # Timeout.
                pending = partials.find_one({'url': url})
                assert 'resolved_at' not in pending
                assert pending['next_retry_at'].replace(tzinfo=timezone.utc) > datetime.now(timezone.utc)
                assert main.scrape_willhaben(config, 1)[0] == []  # Still reserved.
                scraper.scrape_single_listing.assert_called_once_with(url)
                partials.update_one({'url': url}, {'$set': {'next_retry_at': yesterday}})
                recovered, _, _, _ = main.scrape_willhaben(config, 1)
                assert recovered == [updated]
                assert main.scrape_willhaben(config, 1)[0] == []
                assert scraper.scrape_single_listing.call_count == 2
                assert 'resolved_at' not in partials.find_one({'url': url})
            with patch.object(main, 'geocode_listing', return_value={'coordinate_source': 'none'}):
                assert main.save_listings_to_mongodb(recovered, uri, 'immo_ci', 'quality') == 1
            assert db.quality.find_one({'url': url})['price_total'] == 235000
            assert handler.recently_scraped(url)
            assert handler.has_purchase_observation(ad.processed_at, [url])
            assert db.quality.count_documents({'url': url}) == 1
            partials.update_one({'url': url}, {'$set': {'next_retry_at': yesterday}})
            assert not list(handler.claim_partial_purchases('willhaben', []))
            resolved = partials.find_one({'url': url})
            assert resolved['resolved_at'] and 'next_retry_at' not in resolved
        finally:
            db.quality.delete_one({'url': url})
            partials.delete_one({'url': url})


@pytest.mark.integration
def test_same_url_refresh_restores_current_price_and_preserves_history(caplog):
    uri = os.getenv('MONGODB_URI', '')
    if not uri.startswith(('mongodb://localhost:', 'mongodb://127.0.0.1:')):
        pytest.skip('Requires local MongoDB')
    from pymongo import MongoClient
    from uuid import uuid4
    url = 'https://fixture.invalid/' + uuid4().hex
    ad = Listing(url, Source.IMMO_KURIER, title='U-Bahn in 3 Gehminuten', bezirk='1100', address='Landgutgasse 13/11',
                 price_total=259000, area_m2=85, rooms=3, processed_at=time.time())
    ad.validated_url = validated_detail_url(url, BeautifulSoup(f'<h1>{ad.title}</h1>', 'html.parser'))
    set_advertised_walk(ad, ad.title)
    with MongoClient(uri) as client:
        listings = client['immo_ci']['quality']
        handler = object.__new__(MongoDBHandler)
        handler.collection = listings
        try:
            listings.insert_one({'url': url, 'price_total': 220000, 'processed_at': time.time() - 25*86400,
                                 'listing_status': 'taken', 'url_is_valid': False})
            assert not handler.recently_scraped(url)
            assert not handler.has_purchase_observation(ad.processed_at, [url])
            partial = Listing(url, Source.IMMO_KURIER, title=ad.title, area_m2=85, processed_at=time.time())
            with patch('Integration.mongodb_handler.MongoDBHandler'):
                main.save_listings_to_mongodb([partial], uri, 'immo_ci', 'quality')
            assert 'missing price or area' in caplog.text
            assert listings.find_one({'url': url})['price_total'] == 220000
            assert not handler.has_purchase_observation(ad.processed_at, [url])
            with patch('requests.sessions.Session.request') as fetch:
                main.save_listings_to_mongodb([ad], uri, 'immo_ci', 'quality')
                fetch.assert_not_called()
            stored = listings.find_one({'url': url})
            assert 'validated_url' not in stored
            assert stored['price_total'] == 259000
            assert stored['coordinate_source'] == 'exact'
            assert stored['coordinates'] == {'lat': 48.181195, 'lon': 16.376998}
            ad.address = '1100 Wien'
            assert stored['price_history'][0]['price_total'] == 220000
            assert stored['ubahn_walk_minutes'] == 3 and stored['ubahn_walk_source'] == 'listing'
            assert stored['listing_status'] == 'active' and stored['url_is_valid']
            assert handler.recently_scraped(url)
            assert handler.has_purchase_observation(ad.processed_at, [url])
            assert handler.has_purchase_observation(ad.processed_at - 86400)
            assert not handler.has_purchase_observation(ad.processed_at, [])
            assert not handler.has_purchase_observation(ad.processed_at + 1, [url])
            assert not handler.has_purchase_observation(ad.processed_at, ['unrelated'])
            handler.mark_listing_taken(url)
            ad.processed_at = int(ad.processed_at * 1000)
            ad.price_total = 249000
            with patch.object(main, 'validate_url') as validate:
                main.save_listings_to_mongodb([ad], uri, 'immo_ci', 'quality')
                validate.assert_not_called()
            assert not handler.recently_scraped(url)
            withdrawn = listings.find_one({'url': url})
            assert withdrawn['listing_status'] == 'taken'
            assert withdrawn['processed_at'] == stored['processed_at']
            assert withdrawn['price_total'] == 259000
            ad.processed_at = withdrawn['taken_at'] + timedelta(seconds=1)
            with patch('requests.sessions.Session.request') as fetch:
                main.save_listings_to_mongodb([ad], uri, 'immo_ci', 'quality')
                fetch.assert_not_called()
            refreshed = listings.find_one({'url': url})
            assert refreshed['listing_status'] == 'active' and refreshed['url_is_valid']
            assert refreshed['coordinates'] is None and refreshed['coordinate_source'] == 'none'
            assert refreshed['relist_events'][-1]['price_at_removal'] == 259000
            assert refreshed['relist_events'][-1]['price_at_relist'] == 249000
            assert refreshed['processed_at'] == ad.processed_at.replace(tzinfo=timezone.utc).timestamp()
        finally:
            listings.delete_one({'url': url})


def test_scheduled_search_rotates_beyond_first_pages_without_losing_a_failed_page():
    from Application.scraping.purchase_scan import search_pages

    scraper = MagicMock(rotate_pages=True)
    state = {}
    scraper.mongo = object.__new__(MongoDBHandler)
    meta = scraper.mongo.source_meta_collection = MagicMock()
    meta.find_one.side_effect = lambda key: state.get(key['_id'])
    meta.update_one.side_effect = lambda key, update, upsert: state.update({key['_id']: update['$set']})

    def scan(source='willhaben', fetch=lambda page: [str(page), str(page)]):
        return [page for page, _ in search_pages(scraper, source, 4, fetch)]

    assert scan() == [1, 2, 3, 4]
    assert scan() == [1, 2, 5, 6]
    assert scan('derstandard') == [1, 2, 3, 4]
    assert scan(fetch=MagicMock(side_effect=[['1'], ['2'], requests.Timeout()])) == [1, 2]
    assert scraper.source_available is False
    assert scan(fetch=MagicMock(side_effect=[['1'], ['2'], ['7'], ['1']])) == [1, 2, 7]
    assert scraper.source_available and scan() == [1, 2, 3, 4]
    gone = requests.Response()
    gone.status_code = 404
    assert scan(fetch=MagicMock(side_effect=[['1'], ['2'], requests.HTTPError(response=gone)])) == [1, 2]
    assert scraper.source_available and scraper.mongo.purchase_page('willhaben') == 3
    assert not scan(fetch=lambda page: [])
    assert not scraper.source_available


def test_willhaben_respects_both_retry_after_formats_and_defaults_to_an_hour():
    from Application.scraping.willhaben_rate import retry_deadline

    assert retry_deadline('Thu, 01 Jan 1970 00:03:00 GMT') == datetime.fromtimestamp(180, timezone.utc)
    assert retry_deadline('7200') == {'$add': ['$$NOW', 7_200_000]}
    for bad in (None, '', 'later', '9' * 40):
        assert retry_deadline(bad) == {'$add': ['$$NOW', 3_600_000]}


@pytest.mark.parametrize("config, expected", [
    ({"rotate_pages": True}, ['slot', 7, 'slot', 'slot']),
    ({"rotate_pages": True, "quick_scan": True}, ['slot'] * 3),
    ({"criteria": {}}, ['slot'] * 3),
])
def test_only_full_willhaben_scans_wait_between_requests_before_joining_the_queue(config, expected):
    from Application.scraping.willhaben_scraper import WillhabenScraper
    from Application.scraping import willhaben_rate

    scraper = WillhabenScraper(config=config, mongo=MagicMock())
    adapter = scraper.session.get_adapter('https://www.willhaben.at/')
    events = []
    with patch.object(willhaben_rate, 'monotonic', return_value=100) as now, \
         patch.object(willhaben_rate, 'sleep', side_effect=events.append), \
         patch.object(willhaben_rate, 'claim_slot', side_effect=lambda *_: events.append('slot') or 0), \
         patch('requests.adapters.HTTPAdapter.send'):
        adapter.send(None)
        now.return_value = 103
        adapter.send(None)
        now.return_value = 120
        adapter.send(None)
    assert events == expected


@pytest.mark.parametrize("quick_scan, attempts", [(True, 1), (False, 3)])
def test_willhaben_quick_scan_fetches_each_page_once(quick_scan, attempts):
    from Application.scraping import willhaben_scraper

    scraper = willhaben_scraper.WillhabenScraper(config={'criteria': {}}, mongo=MagicMock())
    scraper.quick_scan = quick_scan
    scraper.session = MagicMock()
    scraper.session.get.side_effect = requests.Timeout()
    with patch.object(willhaben_scraper, 'smart_sleep'):
        assert scraper._fetch_with_retry('https://www.willhaben.at/iad/x') is None
    assert scraper.session.get.call_count == attempts


def test_willhaben_contention_defers_after_twenty_seconds_without_sending():
    from Application.scraping.willhaben_rate import WillhabenAdapter, WillhabenPaused

    mongo = MagicMock()
    mongo.source_meta_collection.find_one_and_update.return_value = {'wait_ms': 4000}
    with patch('Application.scraping.willhaben_rate.sleep') as wait, \
         patch('requests.adapters.HTTPAdapter.send') as send, pytest.raises(WillhabenPaused):
        WillhabenAdapter(mongo).send(None)
    assert sum(c.args[0] for c in wait.call_args_list) == 20
    send.assert_not_called()


def test_short_waits_do_not_exhaust_the_willhaben_time_budget():
    from Application.scraping.willhaben_rate import WillhabenAdapter

    mongo = MagicMock()
    mongo.source_meta_collection.find_one_and_update.side_effect = [
        {'wait_ms': ms} for ms in (4000, 1000, 3000, 1000, 3000, 4000, 0)
    ]
    with patch('Application.scraping.willhaben_rate.sleep') as wait, \
         patch('requests.adapters.HTTPAdapter.send') as send:
        WillhabenAdapter(mongo).send(None)
    assert sum(c.args[0] for c in wait.call_args_list) == 16
    send.assert_called_once()


def test_willhaben_closes_only_its_own_database_connection():
    from Application.scraping.willhaben_scraper import WillhabenScraper

    shared = MagicMock()
    with patch('Application.scraping.willhaben_scraper.MongoDBHandler') as handler:
        borrowed = WillhabenScraper(config={'criteria': {}}, mongo=shared)
        borrowed.close()
        shared.close.assert_not_called()
        handler.assert_not_called()
        standalone = WillhabenScraper(config={'criteria': {}})
        standalone.close()
        handler.return_value.close.assert_called_once()


@pytest.mark.integration
def test_willhaben_first_waiter_keeps_its_turn_when_a_faster_job_wakes_first():
    from bson import ObjectId
    from pymongo import MongoClient
    from Application.scraping.willhaben_rate import KEY, claim_slot

    uri = os.getenv('MONGODB_URI', '')
    if not uri.startswith(('mongodb://localhost:', 'mongodb://127.0.0.1:')):
        pytest.skip('Requires local MongoDB')
    with MongoClient(uri) as client:
        meta = client.immo_ci['turn_' + str(ObjectId())]
        try:
            assert claim_slot(meta, ObjectId()) == 0
            slow, fast = ObjectId(), ObjectId()
            assert claim_slot(meta, slow) > 0
            assert claim_slot(meta, fast) > 0
            meta.update_one(KEY, {'$currentDate': {'until': True}})
            assert claim_slot(meta, fast) > 0
            assert claim_slot(meta, slow) == 0
            # The winner asks for its next detail before the other job wakes.
            # The waiting job must keep its place across that grant.
            next_detail = ObjectId()
            assert claim_slot(meta, next_detail) > 0
            assert claim_slot(meta, fast) > 0
            meta.update_one(KEY, {'$currentDate': {'until': True}})
            assert claim_slot(meta, next_detail) > 0
            assert claim_slot(meta, fast) == 0
            assert claim_slot(meta, next_detail) > 0
            # A cancelled job must not hold its turn indefinitely.
            meta.update_one(KEY, {'$set': {'until': datetime(2000, 1, 1)}})
            assert claim_slot(meta, ObjectId()) == 0
        finally:
            meta.drop()


def test_willhaben_project_throttle_stops_without_losing_the_previous_page():
    from Application.scraping.willhaben_scraper import WillhabenScraper
    root = 'https://www.willhaben.at/iad/immobilien/'
    flat = root + 'd/eigentumswohnung/wien/wohnung-1'
    project = root + 'd/neubauprojekt/wien/block-2'
    ad = Listing(flat, Source.WILLHABEN, title='Flat')
    with patch('Application.scraping.willhaben_scraper.MongoDBHandler') as handler, \
         patch('Application.scraping.purchase_scan.smart_sleep'):
        scraper = WillhabenScraper(config={'criteria': {}})
        handler.return_value.recently_scraped_urls.return_value = set()
        scraper.session.get = MagicMock(side_effect=[
            MagicMock(status_code=200, text='', content=f'<a href="{flat}"></a>'.encode()),
            MagicMock(status_code=200, text='', content=f'<a href="{project}"></a>'.encode()),
            MagicMock(status_code=429),
        ])
        scraper.scrape_single_listing = MagicMock(return_value=ad)
        assert scraper.scrape_search_agent_page(root, 3) == [ad]
        assert scraper.blocked and not scraper.source_available
        assert scraper.session.get.call_count == 3


def test_willhaben_full_run_bounds_depth_and_preserves_a_one_page_scan():
    with patch.object(main, 'WillhabenScraper') as factory:
        scraper = factory.return_value
        scraper.scrape_search_agent_page.return_value = []
        mongo = MagicMock()
        main.scrape_willhaben({'rotate_pages': True}, 24, mongo=mongo)
        assert factory.call_args.kwargs['mongo'] is mongo
        assert scraper.scrape_search_agent_page.call_args.kwargs['max_pages'] == 2
        for config, pages in [({}, 8), ({'rotate_pages': True, 'willhaben': {'max_pages': 5}}, 5)]:
            main.scrape_willhaben(config, 24)  # Manual depth is unchanged.
            assert scraper.scrape_search_agent_page.call_args.kwargs['max_pages'] == pages
        main.scrape_willhaben({'quick_scan': True}, 1)
        assert scraper.scrape_search_agent_page.call_args.kwargs['max_pages'] == 1


WILLHABEN_FLAT = 'https://www.willhaben.at/iad/immobilien/d/eigentumswohnung/wien/wohnung-%s'


def willhaben_page(links, status=200):
    return MagicMock(status_code=status, text='', content=''.join(f'<a href="{link}"></a>' for link in links).encode())


def willhaben_pass(config, pages, mongo, respond):
    """Run the real pass on canned pages. Return its result, the search session and the details it fetched."""
    from Application.scraping.willhaben_scraper import WillhabenScraper
    session, fetched = MagicMock(), []
    session.get.side_effect = respond

    def detail(self, url):
        fetched.append(url)
        ad = Listing(url, Source.WILLHABEN, title='Flat', price_total=300000, area_m2=60, processed_at=time.time())
        ad.validated_url = url
        return ad

    with patch('Application.scraping.willhaben_scraper.paced_session', return_value=session) as paced, \
         patch.object(WillhabenScraper, 'scrape_single_listing', detail), \
         patch('Application.scraping.purchase_scan.smart_sleep'), patch.object(main, 'smart_sleep'):
        result = main.scrape_willhaben(config, pages, mongo=mongo)
    return result, session, fetched, paced.call_args.kwargs['full_scan']


def test_scheduled_willhaben_reads_its_two_newest_pages_without_the_cursor_and_still_rechecks_held_ads():
    from urllib.parse import parse_qs, urlparse
    from unittest.mock import call
    from Application.scraping.purchase_quality import PORTALS

    mongo = MagicMock()
    mongo.recently_scraped_urls.side_effect = lambda urls: {url for url in urls if 'willhaben' not in url}
    mongo.claim_partial_purchases.return_value = []
    mongo.stale_purchase_urls.return_value = [WILLHABEN_FLAT % 'held']
    mongo.purchase_page.return_value = 3
    result, session, fetched, full_scan = willhaben_pass(
        {'rotate_pages': True, 'criteria': {}}, 24, mongo,
        lambda url, **_: willhaben_page([WILLHABEN_FLAT % parse_qs(urlparse(url).query)['page'][0]]))

    assert [ad.url for ad in result[0]] == fetched == [WILLHABEN_FLAT % name for name in ('1', '2', 'held')]
    assert result[1:] == ('willhaben', True, False) and full_scan
    assert [parse_qs(urlparse(c.args[0]).query) for c in session.get.call_args_list] == [
        {'page': [page], 'rows': ['90'], 'sort': ['1']} for page in '12']
    mongo.purchase_page.assert_not_called()

    tips = []
    for body in [f'<a href="/immobilien/wohnung-HB7PY{n}"></a>' for n in range(3)] + ['']:
        page = requests.Response()
        page.status_code, page.url, page._content = 200, PORTALS['tips'][0], body.encode()
        tips.append(page)
    with patch('requests.Session.get', side_effect=tips), patch('Application.scraping.portal_scraper.smart_sleep'):
        main.scrape_portal('tips', mongo, {'rotate_pages': True}, 24)
    mongo.purchase_page.assert_called_once_with('tips')
    assert mongo.set_purchase_page.call_args_list == [call('tips', 4), call('tips', 3)]


def test_willhaben_pass_ends_at_the_first_429_and_never_waits_out_a_cooldown():
    flats = [WILLHABEN_FLAT % n for n in range(3)]
    mongo = MagicMock()
    mongo.recently_scraped_urls.return_value = set()
    config = {'rotate_pages': True, 'criteria': {}}
    session = MagicMock()
    session.get.side_effect = [willhaben_page(flats), MagicMock(status_code=429, text='')]
    with patch('Application.scraping.willhaben_scraper.paced_session', return_value=session), \
         patch('Application.scraping.purchase_scan.smart_sleep'):
        assert main.scrape_willhaben(config, 24, mongo=mongo) == ([], 'willhaben', False, True)
    assert [c.args[0] for c in session.get.call_args_list][1:] == flats[:1]  # No second detail or page.

    mongo.source_meta_collection.find_one_and_update.return_value = {'wait_ms': 1_800_000}
    with patch('Application.scraping.willhaben_rate.sleep') as wait, \
         patch('requests.adapters.HTTPAdapter.send') as send:
        assert main.scrape_willhaben(config, 24, mongo=mongo) == ([], 'willhaben', False, True)
    wait.assert_not_called()
    send.assert_not_called()
    mongo.claim_partial_purchases.assert_not_called()
    mongo.stale_purchase_urls.assert_not_called()


def test_hourly_willhaben_visit_spends_one_search_and_25_requests_on_ads_it_has_never_seen(caplog):
    project = 'https://www.willhaben.at/iad/immobilien/d/neubauprojekt/wien/block-%d'
    flats = [WILLHABEN_FLAT % n for n in range(40)]
    units = [WILLHABEN_FLAT % 'unit-new', WILLHABEN_FLAT % 'unit-held']
    held = {*flats[:5], units[1]}
    mongo = MagicMock()
    mongo.recently_scraped_urls.return_value = set()
    mongo.listing_exists.side_effect = held.__contains__
    config = {'rotate_pages': True, 'quick_scan': True, 'criteria': {}, 'willhaben': {'max_pages': 1}}

    def respond(url, **_):
        return willhaben_page(units if '/neubauprojekt/' in url else [project % 1, *flats, project % 2])

    with caplog.at_level('INFO'):
        result, session, fetched, full_scan = willhaben_pass(config, 1, mongo, respond)
    requested = [c.args[0] for c in session.get.call_args_list]
    assert 'rows=90' in requested[0] and 'sort=1' in requested[0] and requested[1:] == [project % 1]
    assert fetched == [units[0], *flats[5:28]] and len(requested) - 1 + len(fetched) == 25
    assert result[1:] == ('willhaben', True, False) and not full_scan  # No ten-second spacing.
    assert [r.getMessage() for r in caplog.records if 'left for a later visit' in r.getMessage()] == [
        'Willhaben hourly visit: 13 listings left for a later visit (limit 25 requests)']
    mongo.claim_partial_purchases.assert_not_called()

    mongo.listing_exists.side_effect = None  # Everything is held: a healthy visit with nothing to fetch.
    assert willhaben_pass(config, 1, mongo, respond)[::2] == (([], 'willhaben', True, False), [])


@pytest.mark.integration
@pytest.mark.parametrize('retry_after', ['120', 'Fri, 01 Jan 2100 00:00:00 GMT'])
def test_willhaben_shares_request_spacing_and_retry_after_with_sweep(retry_after):
    from concurrent.futures import ThreadPoolExecutor
    from pymongo import MongoClient
    from uuid import uuid4
    from Application.cleanup import scheduled_revalidation
    from Application.scraping.willhaben_scraper import WillhabenScraper
    uri = os.getenv('MONGODB_URI', '')
    if not uri.startswith(('mongodb://localhost:', 'mongodb://127.0.0.1:')):
        pytest.skip('Requires local MongoDB')

    url = 'https://www.willhaben.at/iad/immobilien/d/eigentumswohnung/wien/wohnung-123'
    with MongoClient(uri) as client:
        mongo = MagicMock()
        mongo.source_meta_collection = client.immo_ci['pace_' + uuid4().hex]
        mongo.active_listing_snapshots.return_value = [dict(url=url, processed_at=time.time())]
        mongo.record_availability.side_effect = len
        calls = []

        def send(request, **kwargs):
            calls.append(mongo.source_meta_collection.find_one()['until'])
            r = requests.Response()
            r.url, r._content = request.url, b'<h1>Flat</h1>'
            r.status_code = 429 if len(calls) == 2 else 200
            r.headers['Retry-After'] = retry_after
            return r

        try:
            with patch('requests.adapters.HTTPAdapter.send', side_effect=send), \
                 patch('Application.scraping.willhaben_rate.INTERVAL_MS', 150):
                a = WillhabenScraper(config={'criteria': {}}, mongo=mongo)
                b = WillhabenScraper(config={'criteria': {}}, mongo=mongo)
                assert a._fetch_with_retry(url).ok
                assert scheduled_revalidation(mongo, delay=0)['blocked'] == 1
                assert calls[1] - calls[0] >= timedelta(milliseconds=150)
                with pytest.raises(RuntimeError):
                    b._fetch_with_retry(url)
                assert b.blocked and not b.source_available
                assert scheduled_revalidation(mongo, delay=0)['checked'] == 0
                assert len(calls) == 2 and mongo.record_availability.call_count == 1
                meta = mongo.source_meta_collection
                if retry_after == '120':
                    assert 110000 < meta.find_one()['wait_ms'] <= 120000
                else:
                    assert meta.find_one()['until'] == datetime(2100, 1, 1)
                meta.update_one({}, {'$set': {'until': datetime(2000, 1, 1)}})
                with ThreadPoolExecutor(max_workers=2) as pool:
                    assert all(r.ok for r in pool.map(lambda s: s._fetch_with_retry(url), (a, b)))
                assert len(calls) == 4 and calls[3] - calls[2] >= timedelta(milliseconds=150)
        finally:
            mongo.source_meta_collection.drop()


@pytest.mark.parametrize('floor, visible, expected, level', [
    ('1', '1', '1. Stock', 1),
    ('4', '4', '4. Stock', 4),
    ('2. Stockwerk', '', '2. Stock', 2),
    (None, '4. OG', '4. Stock', 4),
    ('0', 'EG', 'Erdgeschoss', 0),
    (None, 'Dachgeschoss', 'Dachgeschoss', None),
    (None, '', None, None),
])
def test_willhaben_floor_comes_from_the_unit_not_the_room_count(floor, visible, expected, level):
    import json
    from Application.rating_calculator import calculate_all_ratings
    from Application.scraping.willhaben_scraper import WillhabenScraper

    url = 'https://www.willhaben.at/iad/immobilien/d/eigentumswohnung/wien/wohnung-123/'
    attrs = [{'name': 'NO_OF_ROOMS', 'values': ['3']}]
    if floor is not None:
        attrs.append({'name': 'FLOOR', 'values': [floor]})
    advert = {'attributes': {'attribute': attrs}}
    data = json.dumps({'props': {'pageProps': {'advertDetails': advert}}})
    html = (f'<script id="__NEXT_DATA__">{data}</script><h1>Helle Wohnung mit Fahrradraum im EG</h1>'
            '<li>Zimmer<span>3</span></li><li data-testid="attribute-item">'
            '<div data-testid="attribute-title"><span>Stockwerk(e)</span></div>'
            f'<div data-testid="attribute-value">{visible}</div></li>'
            '<p>Anzahl Etagen: 9</p><p>Weitere Wohnung im 2. Stock</p>')
    scraper = object.__new__(WillhabenScraper)
    scraper._fetch_with_retry = MagicMock(return_value=MagicMock(status_code=200, url=url, content=html.encode()))
    listing = scraper.scrape_single_listing(url)
    assert (listing.rooms, listing.floor, listing.floor_level) == (3, expected, level)
    # The batch scores again after the scraper converts the source enum to a string.
    assert calculate_all_ratings(vars(listing))['floor_level'] == level


def test_willhaben_public_results_include_embedded_ads_and_skip_only_real_blocks():
    import json
    from Application.scraping.willhaben_scraper import WillhabenScraper, _check_for_block

    scraper = object.__new__(WillhabenScraper)
    path = 'immobilien/d/eigentumswohnung/wien/wohnung-1'
    ad = {'attributes': {'attribute': [{'name': 'SEO_URL', 'values': [path]}]}}
    result = {'advertSummaryList': {'advertSummary': [ad]}}
    data = json.dumps({'props': {'pageProps': {'searchResult': result}}})
    html = (f'<script id="__NEXT_DATA__">{data}</script><script src="https://developers.cloudflare.com"></script>'
            f'<a href="/iad/{path}"></a><a href="/iad/{path}2"></a><a href="https://other.invalid/iad/{path}"></a>')
    _check_for_block(MagicMock(status_code=200, text=html))
    url = 'https://www.willhaben.at/iad/' + path
    assert scraper.extract_listing_urls(BeautifulSoup(html, 'html.parser')) == [url, url + '2']
    assert scraper.extract_rooms(BeautifulSoup('<h1>Schöne 2,5-Zimmer-Wohnung</h1>', 'html.parser')) == 2.5
    for status, body in [(200, '<form id="challenge-form"></form>'), (200, 'Verify you are human'), (429, html)]:
        with pytest.raises(RuntimeError):
            _check_for_block(MagicMock(status_code=status, text=body))


def test_derstandard_reads_apartment_sale_and_rejects_promoted_unrelated_ads():
    import json
    from Application.scraping.derstandard_scraper import DerStandardScraper

    url = 'https://immobilien.derstandard.at/detail/123'
    home = {'@type': 'Apartment', 'address': {'postalCode': '1160'},
            'floorSize': {'value': '58,4'}, 'numberOfRooms': '2.5'}
    sale = {'@type': 'RealEstateListing', 'url': url, 'name': 'Altbau', 'mainEntity': home,
            'offers': {'priceCurrency': 'EUR', 'price': '350000', 'businessFunction': {'@id': 'gr#Sell'}}}

    def parse(preview=''):
        html = (f'<meta property="og:image" content="{preview}">'
                f'<script type="application/ld+json">{json.dumps(sale)}</script>'
                '<div class="sc-metadata-item"><span class="sc-metadata-label">Baujahr</span>'
                '<span class="sc-metadata-value">1912</span></div>')
        return DerStandardScraper.structured_sale(BeautifulSoup(html, 'html.parser'), url)

    data = parse()
    assert (data['price_total'], data['area_m2'], data['rooms'], data['year_built']) == (350000, 58.4, 2.5, 1912)
    asset = 'https://i.prod.mp-dst.onyx60.com/plain/immoimporte/home.jpg/~/'
    gallery = asset + 'first/format:jpg/rs:fit:1200:900:1'
    preview = asset + 'second/format:jpg/rs:fill:1200:630:1'
    sale['image'] = [gallery]
    assert parse(preview)['image_url'] == preview
    sale['image'] = [gallery, gallery + '2']
    assert parse(preview)['image_urls'] == [preview, gallery + '2']
    sale['image'] = {'@type': 'ImageObject'}
    assert parse()['price_total'] == 350000 and parse()['image_urls'] == []
    sale['image'] = gallery
    assert parse()['image_url'] == gallery
    assert parse(preview.replace('home.jpg', 'other.jpg'))['image_url'] == gallery
    assert parse(preview.replace('https:', 'http:'))['image_url'] == gallery
    sale['offers']['price'] = 'Preis auf Anfrage'
    assert parse()['price_on_request'] and parse()['price_total'] is None
    sale['offers']['price'] = None
    assert not parse()['price_on_request']
    for target, key, wrong in [(home, '@type', 'House'), (home['address'], 'postalCode', 2232),
                               (sale, 'url', url + '4'), (sale['offers'], 'businessFunction', {'@id': 'gr#LeaseOut'})]:
        original = target[key]
        target[key] = wrong
        with pytest.raises(ValueError):
            parse()
        target[key] = original


def test_source_outage_or_failed_save_cannot_be_masked_by_other_sources():
    mongo = MagicMock()
    ad = Listing('https://www.dibeo.at/expose/1', Source.IMMO_KURIER, price_total=230000, area_m2=59)
    results = {'immo_kurier': {'source_available': True, 'listings': [ad]},
               'willhaben': {'source_available': False, 'listings': []}}
    started = time.time()
    mongo.has_purchase_observation.side_effect = [True, False]
    with pytest.raises(RuntimeError, match='willhaben'):
        main.check_purchase_coverage(mongo, results, started)
    mongo.has_purchase_observation.assert_any_call(started, [ad.url], source='immo_kurier')
    results['willhaben']['source_available'] = True
    mongo.has_purchase_observation.side_effect = [False, True]
    mongo.add_purchase_failure.return_value = 3
    with pytest.raises(RuntimeError, match='immo_kurier'):
        main.check_purchase_coverage(mongo, results, started)
    mongo.has_purchase_observation.assert_called_with(started - 86400, None, source='willhaben')
    mongo.add_purchase_failure.assert_called_once_with('immo_kurier')


def test_derstandard_cleanup_requires_visible_removal_evidence_and_checks_snapshot():
    mongo = MagicMock()
    url = 'https://immobilien.derstandard.at/detail/4041'
    mongo.active_listing_snapshots.return_value = [dict(url=url, processed_at=123, source_enum='derstandard')]
    with patch('Application.cleanup.requests.Session.head', return_value=MagicMock(status_code=200, url=url)), \
         patch('Application.cleanup.requests.Session.get') as fetch:
        fetch.return_value.status_code = 200
        fetch.return_value.iter_content.return_value = [b'<script>404</script><h1>Wohnung 4041</h1>']
        assert mark_taken_listings(mongo)['newly_taken'] == 0
        fetch.return_value.iter_content.return_value = [b'<h1>Diese Anzeige wurde entfernt</h1>']
        assert mark_taken_listings(mongo)['newly_taken'] == 1
        mongo.mark_listing_taken.assert_called_once_with(url, checked_at=ANY, expected_processed_at=123)


@pytest.mark.integration
def test_old_purchases_rotate_without_renewing_failed_observations_or_overwriting_newer_data():
    uri = os.getenv('MONGODB_URI', '')
    if not uri.startswith(('mongodb://localhost:', 'mongodb://127.0.0.1:')):
        pytest.skip('Requires local MongoDB')
    from pymongo import MongoClient
    from uuid import uuid4

    with MongoClient(uri) as client:
        handler = object.__new__(MongoDBHandler)
        rows = handler.collection = client['immo_ci']['stale_' + uuid4().hex]
        now = int(time.time())
        old = now - 10 * 86400
        base = dict(source_enum='willhaben', price_total=300000, area_m2=60, processed_at=old)
        try:
            rows.insert_many([dict(base, url=name, **fields) for name, fields in [
                ('first', {}), ('second', {}), ('seen', {}), ('coop', {'is_genossenschaft': True}),
                ('other', {'source_enum': 'derstandard'}), ('taken', {'listing_status': 'taken'}),
                ('auction', {'title': 'Bieterverfahren'}), ('invalid', {'url_is_valid': False}),
                ('date', {'processed_at': datetime.now(timezone.utc)}),
                *[(str(scale), {'processed_at': now * scale}) for scale in [1, 1000, 10**6, 10**9]],
            ]])
            assert list(handler.stale_purchase_urls('willhaben', {'seen'}, limit=1)) == ['first']
            assert list(handler.stale_purchase_urls('willhaben', {'seen'})) == ['second']
            assert not list(handler.stale_purchase_urls('willhaben', {'seen'}))
            first = rows.find_one({'url': 'first'})
            assert first['processed_at'] == old and first['price_total'] == 300000
            rows.update_one({'url': 'first'}, {'$set': {'processed_at': now}})
            checked = datetime.fromtimestamp(now - 90, timezone.utc)
            assert not handler.mark_listing_taken('first', checked_at=checked, expected_processed_at=old)
            assert handler.mark_listing_taken('second', checked_at=checked, expected_processed_at=old)
            closed = rows.find_one({'url': 'second'})
            assert closed['processed_at'] == old
            assert closed['taken_at'] == closed['availability_checked_at'] == checked.replace(tzinfo=None)
            rows.update_one({'url': 'first'}, {'$set': {'availability_checked_at': checked + timedelta(seconds=5)}})
            assert not handler.mark_listing_taken('first', checked_at=checked, expected_processed_at=now)
            assert handler.has_purchase_observation(now - 1, source='willhaben')
            assert not handler.has_purchase_observation(now - 1, source='derstandard')
        finally:
            rows.drop()


def test_cooldown_does_not_hide_failed_discovery_or_repeat_the_failed_detail():
    from Application.scraping.purchase_scan import DetailChecks

    scraper = MagicMock(source_available=True, rotate_pages=True, detail_checks=DetailChecks())
    scraper.mongo.recently_scraped_urls.side_effect = [{'cached'}, set()]
    scraper.mongo.claim_partial_purchases.return_value = []
    scraper.mongo.stale_purchase_urls.return_value = []
    assert list(scraper.detail_checks.pending(scraper.mongo, ['cached'])) == []
    assert main._finish_search(scraper, 'derstandard', [])[2]
    assert list(scraper.detail_checks.pending(scraper.mongo, ['failed'])) == ['failed']
    assert not main._finish_search(scraper, 'derstandard', [])[2]
    scraper.mongo.stale_purchase_urls.assert_called_with('derstandard', {'failed'})


@pytest.mark.parametrize('redirected', [False, True])
def test_derstandard_verifies_actual_page_before_using_surviving_metadata(redirected):
    from Application.scraping.derstandard_scraper import DerStandardScraper

    scraper = object.__new__(DerStandardScraper)
    scraper.driver = None
    scraper.use_selenium = False
    scraper.session = MagicMock()
    scraper.timeout = 1
    url = 'https://immobilien.derstandard.at/detail/15300000'
    page = scraper.session.get.return_value
    page.status_code = 200
    page.url = url + '1' if redirected else url
    page.text = '<title>Wohnung in Wien</title>' + ('' if redirected else 'Diese Anzeige wurde entfernt')
    with patch.object(scraper, 'structured_sale') as parse:
        assert scraper.scrape_single_listing(url) is None
        parse.assert_not_called()


@pytest.mark.integration
def test_transfer_history_survives_reservation_release_and_purchase_cleanup():
    from Application.cleanup import deep_cleanup_database, comprehensive_cleanup_all_listings, clean_stale_or_broken_listings
    from Project.scripts.cleanup_empty_titles import CLEANUP_QUERY
    from pymongo import MongoClient
    from uuid import uuid4

    uri = os.getenv('MONGODB_URI', '')
    if not uri.startswith(('mongodb://localhost:', 'mongodb://127.0.0.1:')):
        pytest.skip('Requires local MongoDB')
    with MongoClient(uri) as client:
        handler = object.__new__(MongoDBHandler)
        rows = handler.collection = client['immo_ci']['transfer_' + uuid4().hex]
        url = 'https://www.willhaben.at/iad/immobilien/d/mietwohnungen/wien/wien-1110-simmering/wohnung-12345/'
        original = dict(url=url, coop_kind='private_transfer', processed_at=time.time() - 400 * 86400,
                        title='', price_per_m2=12, area_m2=60, score=43, sent_to_telegram=True)
        try:
            rows.insert_many([dict(original, url=url.replace('mietwohnungen', 'eigentumswohnung')), dict(original)])
            for status, rent in [('reserved', 720), ('active', 750), ('sold', 750)]:
                row, = handler.transfer_snapshots()
                assert row['url'] == url
                assert handler.record_transfer_check(row, status, rent, 15360)
                assert not handler.record_transfer_check(row, 'expired', None)
                assert rows.find_one({**original, 'monthly_rent_eur': rent, 'transfer_status': status, 'own_funds': 15360})
                # The generic HEAD probe cannot tell a reservation from a removal.
                with patch('Application.cleanup.requests.Session.head', return_value=MagicMock(status_code=404)) as head:
                    mark_taken_listings(handler)
                    comprehensive_cleanup_all_listings(handler, verify_urls=True)
                    head.assert_not_called()
            assert handler.transfer_snapshots() == []
            assert handler.known_transfer_ids() == {'12345'}
            assert rows.count_documents(CLEANUP_QUERY) == 0
            clean_stale_or_broken_listings(handler, aggressive=False, verify_urls=False)
            comprehensive_cleanup_all_listings(handler, verify_urls=False)
            deep_cleanup_database(handler)
            assert rows.find_one({**original, 'listing_status': 'taken', 'monthly_rent_eur': 750})

            # Two different ad IDs can have identical copy and dimensions.
            ad = dict(is_genossenschaft=True, coop_kind='private_transfer', source_enum='willhaben',
                      title='Genossenschaftswohnung', bezirk='1110', rooms=2, area_m2=60, price_total=750)
            with patch('Integration.mongodb_handler.geocode_listing'):
                for number in ('22345', '32345'):
                    assert handler.upsert_coop_listing(dict(ad, url=url.replace('12345', number))) == 'inserted'
                renamed = url.replace('wohnung-12345', 'neu-22345')
                assert handler.upsert_coop_listing(dict(ad, url=renamed, title='New title')) == 'duplicate'
        finally:
            rows.drop()


@pytest.mark.integration
def test_cleanup_preserves_rentals_and_history_during_source_outages():
    from Application.cleanup import deep_cleanup_database, comprehensive_cleanup_all_listings, clean_stale_or_broken_listings
    from pymongo import MongoClient
    from uuid import uuid4

    uri = os.getenv('MONGODB_URI', '')
    if not uri.startswith(('mongodb://localhost:', 'mongodb://127.0.0.1:')):
        pytest.skip('Requires local MongoDB')
    with MongoClient(uri) as client:
        handler = object.__new__(MongoDBHandler)
        rows = handler.collection = client['immo_ci']['cleanup_' + uuid4().hex]
        base = dict(area_m2=70, price_total=900, score=43, processed_at=time.time())
        try:
            rows.insert_many([dict(base, url='direct', coop_source='bautraeger_direct'),
                              dict(base, url='private', coop_kind='private_transfer'),
                              dict(base, url='bad'),
                              dict(base, url='sale', source='derstandard', source_enum='derstandard', price_total=300000)])
            with patch('Application.cleanup.requests.Session.head') as head:
                deep_cleanup_database(handler)
                # Even a broad purchase cleanup must leave both rental sources alone.
                assert handler.hide_invalid({'price_total': {'$lt': 1000}}) == 0
                comprehensive_cleanup_all_listings(handler, verify_urls=False)
                head.assert_not_called()
                for response in [requests.Timeout(), MagicMock(status_code=403), MagicMock(status_code=429)]:
                    head.side_effect = [response]
                    clean_stale_or_broken_listings(handler, aggressive=True, verify_urls=True)
                assert rows.count_documents({}) == 4
                assert [row['url'] for row in rows.find({'url_is_valid': False})] == ['bad']
                head.side_effect = [MagicMock(status_code=410)]
                clean_stale_or_broken_listings(handler, aggressive=True, verify_urls=True)
                assert rows.find_one({'url': 'sale'})['listing_status'] == 'taken'
                assert not handler.active_listing_snapshots(['derstandard'])
        finally:
            rows.drop()


def test_derstandard_cyclic_scan_wraps_after_last_advertised_page():
    scraper = object.__new__(main.DerStandardScraper)
    scraper.driver = None
    scraper.use_selenium = True
    scraper.base_url = 'https://immobilien.derstandard.at'
    scraper.mongo = MagicMock()
    scraper.rotate_pages = True
    scraper.mongo.purchase_page.return_value = 501
    scraper.get_page_with_selenium = MagicMock(side_effect=[
        '<nav class="pagination"><button>1</button><button>…</button><button>500</button></nav>'
        '<a href="/detail/1234">Home</a>',
        '<a href="/detail/1235">Home</a>',
    ])
    assert len(scraper.extract_listing_urls(scraper.base_url + '/suche', 24)) == 2
    assert scraper.get_page_with_selenium.call_count == 2
    assert scraper.source_available
    scraper.mongo.set_purchase_page.assert_called_once_with('derstandard', 3)


def test_derstandard_keeps_location_in_the_listing_out_of_diagnostics(caplog, capsys):
    import logging
    from Application.scraping import derstandard_scraper as portal
    from Application.scraping.purchase_scan import DetailChecks

    scraper = object.__new__(portal.DerStandardScraper)
    scraper.driver = None
    scraper.config = {}
    scraper.criteria = {}
    scraper.mongo = MagicMock()
    scraper.mongo.recently_scraped_urls.return_value = set()
    scraper.detail_checks = DetailChecks()
    scraper.search_url = 'https://immobilien.derstandard.at/suche/wien/kaufen-wohnung'
    url = 'https://immobilien.derstandard.at/detail/123456'
    home = Listing(url, Source.DERSTANDARD, title='Private fixture title', address='Testgasse 123',
                   bezirk='1170', price_total=300000, area_m2=70, rooms=3, processed_at=time.time())
    scraper.source_available = True
    scraper.listing_pages = MagicMock(return_value=[(1, [url])])
    scraper.scrape_single_listing = MagicMock(return_value=home)
    with patch.object(portal, 'DerStandardScraper', return_value=scraper), patch('Application.scraping.purchase_scan.smart_sleep'), \
         caplog.at_level(logging.INFO):
        found, = scraper.scrape_search_results(scraper.search_url, max_pages=1)
        scraper.detail_checks = DetailChecks()
        portal.test_derstandard_scraper()
    scraper.mongo.insert_listing.assert_not_called()
    written = vars(found)
    assert written['bezirk'] == '1170' and written['address'] == 'Testgasse 123'
    main.print_listing_summary(written)
    output = caplog.text + capsys.readouterr().out
    assert 'Scraped and processed 1 listings' in output
    for private_field in ('Testgasse 123', 'Private fixture title', '1170'):
        assert private_field not in output


@pytest.mark.parametrize('status', [404, 410])
def test_willhaben_never_parses_removed_detail_or_project(status):
    from Application.scraping import willhaben_scraper as portal

    scraper = object.__new__(portal.WillhabenScraper)
    scraper.session = MagicMock()
    scraper.headers = {}
    # Use a truthy response even on 404/410 to prove the explicit status check.
    response = scraper.session.get.return_value
    response.status_code = status
    response.content = b'<h1>Stale listing title</h1>'
    with patch.object(portal, 'BeautifulSoup') as parse, patch.object(portal, 'smart_sleep'):
        assert scraper.scrape_single_listing('https://www.willhaben.at/iad/immobilien/d/flat') is None
        assert scraper.expand_project_to_units('https://www.willhaben.at/iad/immobilien/d/neubauprojekt/1') == []
        parse.assert_not_called()
        assert scraper.session.get.call_count == 2


def test_recovery_saves_healthy_portals_before_reporting_missing_source(monkeypatch):
    monkeypatch.setattr(sys, 'argv', ['run.py', '--purchase-refresh', '--skip-images', '--sources', 'willhaben,immo_kurier,derstandard'])
    sample = Listing('https://www.dibeo.at/expose/1', Source.IMMO_KURIER,
                     price_total=300000, area_m2=70, rooms=3, processed_at=time.time())
    mongo = MagicMock()
    mongo.has_purchase_observation.side_effect = lambda since, urls=None, source=None: source != 'willhaben'
    with patch.object(main, 'load_config', return_value={'mongodb_uri': 'mongodb://fake/'}), \
         patch.object(main, 'MongoDBHandler', return_value=mongo), \
         patch.object(main, 'scrape_willhaben', return_value=([], 'willhaben', False)), \
         patch.object(main, 'scrape_immo_kurier', return_value=([sample], 'immo_kurier', True)), \
         patch.object(main, 'scrape_derstandard', return_value=([], 'derstandard', True)), \
         patch.object(main, 'calculate_listing_score', return_value=50), \
         patch.object(main, 'print_listing_summary') as details, \
         patch.object(main, 'save_listings_to_mongodb', return_value=1) as save:
        with pytest.raises(RuntimeError, match='Incomplete purchase coverage: willhaben'):
            main.main()
        save.assert_called_once_with([sample], raise_on_error=True, deferred_urls=set())
        details.assert_not_called()


def test_tracked_partial_resolves_only_after_the_canonical_ad_is_saved():
    canonical = 'https://www.findmyhome.at/1234567'
    raw = canonical + '/?ref=search'
    handler = object.__new__(MongoDBHandler)
    handler.db = MagicMock()
    handler.collection = MagicMock()
    partials = handler.db['partial_purchases']
    observed = datetime.now(timezone.utc)
    row = {'_id': 1, 'url': raw, 'observed_at': observed}
    partials.find_one_and_update.side_effect = [row, None, row, None]
    handler.has_purchase_observation = MagicMock(side_effect=[False, True])
    assert list(handler.claim_partial_purchases('findmyhome', [])) == [canonical]
    partials.update_one.assert_not_called()
    assert not list(handler.claim_partial_purchases('findmyhome', []))
    assert canonical in handler.has_purchase_observation.call_args.args[1]
    selector, update = handler.collection.update_one.call_args.args
    assert selector['url'] == canonical and selector['source_enum'] == 'findmyhome'
    assert update['$set']['first_scraped_at'] == observed.timestamp()
    assert 'resolved_at' in partials.update_one.call_args.args[1]['$set']


@pytest.mark.integration
def test_history_survives_cleanup_and_multiple_same_url_returns():
    from Application.cleanup import deep_cleanup_database, comprehensive_cleanup_all_listings, clean_stale_or_broken_listings
    from pymongo import MongoClient
    from uuid import uuid4

    uri = os.getenv('MONGODB_URI', '')
    if not uri.startswith(('mongodb://localhost:', 'mongodb://127.0.0.1:')):
        pytest.skip('Requires local MongoDB')
    with MongoClient(uri) as client:
        handler = object.__new__(MongoDBHandler)
        rows = handler.collection = client.immo_ci['history_' + uuid4().hex]
        first = time.time() - 400 * 86400
        url = 'https://fixture.invalid/repost'
        try:
            rows.insert_many([dict(url=url, first_scraped_at=first, processed_at=first, price_total=315000,
                                   agency_name='Wien Haus GmbH', special_features=['Baurecht'],
                                   area_m2=60, score=75, sent_to_telegram=True, source_enum='derstandard'),
                              dict(url=None, processed_at=first, score=10)])
            assert handler.mark_listing_taken(url)
            taken = rows.find_one({'url': url})['taken_at']
            assert not handler.mark_listing_taken(url)
            deep_cleanup_database(handler)
            comprehensive_cleanup_all_listings(handler, verify_urls=False)
            clean_stale_or_broken_listings(handler, verify_urls=False)
            assert rows.count_documents({}) == 2
            assert rows.find_one({'url': None})['url_is_valid'] is False
            for i in range(2):
                ad = Listing(url, Source.DERSTANDARD, title='Flat', bezirk='1020', area_m2=60,
                             special_features=None if i == 0 else [],
                             price_total=300000 - 10000 * i, processed_at=time.time() + 1)
                ad.validated_url = url
                main.save_listings_to_mongodb([ad], uri, 'immo_ci', rows.name)
                current = rows.find_one({'url': url})
                assert current['first_scraped_at'] == first
                assert current['price_at_scrape'] == 315000
                assert current['sent_to_telegram'] and current['url_is_valid']
                assert current['special_features'] == (['Baurecht'] if i == 0 else [])
                assert current['agency_name'] == current['relist_events'][i]['agency_name'] == 'Wien Haus GmbH'
                assert current['relist_events'][i]['delisted_at'] == taken
                assert current['relist_events'][i]['price_at_relist'] == ad.price_total
                assert current['times_relisted'] == i + 1 and current['taken_at'] is None
                assert handler.mark_listing_taken(url)
                taken = rows.find_one({'url': url})['taken_at']
        finally:
            rows.drop()


def test_only_attributed_business_names_are_used_for_agency_comparisons():
    from Application.scraping.purchase_quality import advertised_agency
    soup = BeautifulSoup('<script type="application/ld+json">{"offers":{"seller":'
                         '{"@type":"Organization","name":"Wien Haus GmbH"}}}</script>', 'html.parser')
    assert advertised_agency(soup) == 'Wien Haus GmbH'
    assert advertised_agency(soup, {'contactDetails': {'companyName': 'Hof   Immobilien'}}) == 'Hof Immobilien'
    private = BeautifulSoup('<script type="application/ld+json">{"seller":'
                            '{"@type":"Person","name":"Private Individual"}}</script>', 'html.parser')
    assert advertised_agency(private, {'advertiserInfo': {'name': 'Private Individual'}}) is None


def test_sweep_prioritises_current_ads_but_rotates_oldest_checks():
    from Application.cleanup import due_checks
    now = time.time()
    rows = [dict(url=f'https://example.org/{i}', processed_at=now,
                 availability_checked_at=now - (10 + i) * 3600) for i in range(5)]
    rows += [dict(url='https://immobilien.derstandard.at/detail/123', processed_at=now),
             dict(url='https://example.org/old', processed_at=now - 8 * 86400),
             dict(url='https://example.org/fresh', processed_at=now, availability_checked_at=now),
             dict(url='https://example.org/stale', processed_at=1, availability_checked_at=now - 12 * 3600)]
    (host, queue), = due_checks(rows, now)
    assert host == 'example.org'
    assert [r['url'].split('/')[-1] for r, _ in queue] == ['4', '3', '2', 'old', '1', '0']


def test_sweep_tolerates_earlier_checks_in_the_next_run():
    from Application.cleanup import due_checks

    now = time.time()
    rows = [dict(url=f'https://example.org/{i}', processed_at=now - age * 86400,
                 availability_checked_at=now - hours * 3600)
            for i, (age, hours) in enumerate([(0, 2.9), (0, 3), (8, 22.9), (8, 23)])]
    (_, queue), = due_checks(rows, now)
    assert [row for row, _ in queue] == [rows[1], rows[3]]


def test_willhaben_status_must_belong_to_this_exact_ad():
    from Application.cleanup import probe_listing
    url = 'https://www.willhaben.at/iad/immobilien/d/eigentumswohnung/wien/1020/flat-4242/'
    row = {'url': url, 'source_enum': 'willhaben'}
    http = MagicMock()
    resp = http.get.return_value
    resp.status_code = 200
    resp.url = 'https://www.willhaben.at/iad/search?fromExpiredAdId=4242'
    assert probe_listing(row, http, 5, detail=True) == 'removed'
    resp.url = resp.url.replace('4242', '123')
    assert probe_listing(row, http, 5, detail=True) == 'unknown'
    resp.url = url
    observations = [
        (123, 'sold', 1, 'unknown'), (4242, 'sold', 1, 'sold'), (4242, 'reserved', 5, 'reserved'),
        (4242, 'active', 0, 'active'), (4242, 'active', 5, 'unknown'), (4242, None, 5, 'unknown'),
        (4242, 'expired', 1, 'removed'), (4242, 'removed', 1, 'removed'),
    ]
    for ad_id, status, disposed, expected in observations:
        import json
        advert = {'id': ad_id, 'advertStatus': {'id': status}, 'disposed': disposed}
        data = {'props': {'pageProps': {'advertDetails': advert}}}
        resp.iter_content.return_value = [f'<script id="__NEXT_DATA__">{json.dumps(data)}</script>'.encode()]
        assert probe_listing(row, http, 5, detail=True) == expected
    assert resp.close.call_count == 2 + len(observations)


@pytest.mark.integration
def test_scheduled_sweep_checkpoints_progress_without_renewing_prices():
    from Application.cleanup import scheduled_revalidation
    from pymongo import MongoClient
    from uuid import uuid4

    uri = os.getenv('MONGODB_URI', '')
    if not uri.startswith(('mongodb://localhost:', 'mongodb://127.0.0.1:')):
        pytest.skip('Requires local MongoDB')
    with MongoClient(uri) as client:
        handler = object.__new__(MongoDBHandler)
        rows = handler.collection = client.immo_ci['probe_' + uuid4().hex]
        stamp = time.time()
        try:
            rows.insert_many([dict(url='https://test.invalid/' + str(i), processed_at=stamp) for i in range(6)])
            rows.insert_one(dict(url='https://test.invalid/private', coop_kind='private_transfer'))
            stale = handler.active_listing_snapshots()
            with patch('Application.cleanup.probe_listing', side_effect=['reserved', 'sold', 'unknown', 'blocked']):
                stats = scheduled_revalidation(handler, delay=0)
            assert stats['checked'] == stats['saved'] == 4 and stats['due'] == 6
            assert rows.count_documents({'listing_status': 'taken', 'offline_reason': 'sold'}) == 1
            assert rows.count_documents({'purchase_reserved': True}) == 1
            assert rows.count_documents({'processed_at': stamp}) == 6
            with patch('Application.cleanup.probe_listing', return_value='reachable'):
                assert scheduled_revalidation(handler, delay=0)['checked'] == 2
            assert handler.record_availability([(r, 'removed', datetime.now(timezone.utc)) for r in stale]) == 0
            assert rows.count_documents({'listing_status': 'taken'}) == 1
            assert not rows.find_one({'coop_kind': 'private_transfer'}).get('availability_checked_at')
        finally:
            rows.drop()


def results_page(total, *ads):
    """A Willhaben results page with (ad ID, status) pairs."""
    return {'rowsFound': total, 'rowsRequested': 2, 'advertSummaryList': {'advertSummary': [
        {'id': str(number), **({'advertStatus': {'id': status}} if status else {})} for number, status in ads]}}


def sweep_willhaben(rows, pages, probe=None):
    """Run the scheduled sweep on these ads and return its counts, the saved states and the ads read one by one."""
    from Application.cleanup import scheduled_revalidation

    saved, read = {}, []
    handler = MagicMock()
    handler.active_listing_snapshots.return_value = rows

    def record(batch, listed=False):
        saved.update({row['url'].rstrip('/').rsplit('-', 1)[1]: state for row, state, _ in batch})
        return len(batch)

    def detail(row, *args, **kwargs):
        read.append(row['url'].rstrip('/').rsplit('-', 1)[1])
        return (probe or {}).get(read[-1], 'active')

    handler.record_availability.side_effect = record
    with patch('repair_willhaben_prices.catalogue_page', side_effect=pages) as load, \
            patch('Application.cleanup.probe_listing', side_effect=detail):
        handler.stale_purchase_urls.return_value = iter(())
        stats = scheduled_revalidation(handler, delay=0)
    return stats, saved, read, load.call_count


def willhaben_ads(*numbers, **fields):
    return [dict(url=f'https://www.willhaben.at/iad/immobilien/d/eigentumswohnung/wien/wien-1100/flat-{number}/',
                 source_enum='willhaben', processed_at=time.time(), **fields) for number in numbers]


def test_results_pages_confirm_active_ads_and_leave_the_rest_to_detail_checks():
    rows = willhaben_ads(1, 2, 3, 4, 5, 6) + willhaben_ads(7, purchase_reserved=True)
    rows.append(dict(willhaben_ads(8)[0], url='https://www.willhaben.at/iad/immobilien/d/haus-kaufen/wien/house-8/'))
    pages = [results_page(8, (1, 'active'), (2, 'active')), results_page(8, (3, 'reserved'), (4, 'active')),
             results_page(8, (5, None), (7, 'active')), results_page(8, (8, 'active'), (99, 'active'))]
    stats, saved, read, loaded = sweep_willhaben(rows, pages, {'3': 'reserved', '6': 'removed', '7': 'reserved'})
    assert loaded == 4
    assert sorted(read) == ['3', '5', '6', '7', '8']
    assert saved == {'1': 'active', '2': 'active', '3': 'reserved', '4': 'active', '5': 'active',
                     '6': 'removed', '7': 'reserved', '8': 'active'}
    assert stats['due'] == stats['checked'] == stats['saved'] == 8 and stats['listed'] == 3


@pytest.mark.parametrize('second', [RuntimeError('down'), KeyError('props'), results_page(6, (3, None), (4, None)),
                                    dict(results_page(6, (3, 'active')), rowsRequested=0)])
def test_unreadable_results_pages_fall_back_to_detail_checks(second):
    stats, saved, read, loaded = sweep_willhaben(
        willhaben_ads(1, 2, 3, 4, 5), [results_page(6, (1, 'active'), (2, 'active')), second])
    assert loaded == 2 and sorted(read) == ['3', '4', '5']
    assert len(saved) == stats['checked'] == 5


def test_a_pause_on_the_results_pages_stops_willhaben_and_keeps_what_was_confirmed():
    from Application.scraping.willhaben_rate import WillhabenPaused

    rows = willhaben_ads(1, 2, 3, 4) + [dict(url='https://example.org/9-9', source_enum='wohnnet', processed_at=time.time())]
    stats, saved, read, _ = sweep_willhaben(rows, [results_page(4, (1, 'active'), (2, 'active')), WillhabenPaused('429')])
    assert saved == {'1': 'active', '2': 'active', '9': 'active'} and read == ['9']
    assert stats['due'] == 5 and stats['checked'] == 3


def test_an_ad_confirmed_by_the_results_still_gets_its_own_page_read_every_two_days():
    now, day = time.time(), 86400
    rows = (willhaben_ads(1) + willhaben_ads(2, page_checked_at=datetime.fromtimestamp(now - 3 * day, timezone.utc))
            + willhaben_ads(3, 4, 5, 6))
    for row, days in zip(rows, (1, 5, 4, 2.5, 8, 1)):
        row['processed_at'] = now - days * day
    page = results_page(6, *((number, 'active') for number in range(1, 6)))
    stats, saved, read, _ = sweep_willhaben(rows, [page, page, page], {'3': 'reserved'})
    # The ad that isn't listed comes first, then the overdue ones, oldest first. Ad 5 left the site after seven days.
    assert read == ['6', '3', '2', '4']
    assert saved['3'] == 'reserved' and saved['5'] == 'active'
    assert stats['own_page_due'] == 3 and stats['listed'] == 5 and stats['due'] == stats['checked'] == stats['saved'] == 9


@pytest.mark.integration
@pytest.mark.parametrize('failed', ['unknown', 'blocked'])
def test_a_failed_page_check_is_repeated_in_the_next_run_after_the_other_ads(failed):
    from pymongo import MongoClient
    from uuid import uuid4

    uri = os.getenv('MONGODB_URI', '')
    if not uri.startswith(('mongodb://localhost:', 'mongodb://127.0.0.1:')):
        pytest.skip('Requires local MongoDB')
    from Application.cleanup import scheduled_revalidation

    with MongoClient(uri) as client:
        handler = object.__new__(MongoDBHandler)
        rows = handler.collection = client.immo_ci['own_page_' + uuid4().hex]
        rows.insert_many([dict(ad, processed_at=time.time() - days * 86400)
                          for ad, days in zip(willhaben_ads(1, 2, 3), (6, 5, 4))])
        page = results_page(3, (1, 'active'), (2, 'active'), (3, 'active'))

        def sweep(states):
            # Four hours pass between two runs.
            rows.update_many({}, {'$unset': {'availability_checked_at': ''}})
            with patch('repair_willhaben_prices.catalogue_page', return_value=page), \
                    patch('Application.scraping.willhaben_scraper.WillhabenScraper'), \
                    patch('Application.cleanup.paced_session'), \
                    patch('Application.cleanup.probe_listing', side_effect=states) as probe:
                scheduled_revalidation(handler, delay=0)
            return [call.args[0]['url'].rstrip('/')[-1] for call in probe.call_args_list]

        try:
            if failed == 'blocked':  # A block ends the run for this site.
                assert sweep(['blocked']) == ['1']
                assert sweep(['active', 'active', 'reserved']) == ['2', '3', '1']
            else:
                assert sweep(['unknown', 'active', 'active']) == ['1', '2', '3']
                assert sweep(['reserved']) == ['1']
            assert sweep(['reserved']) == ['1']  # The others were read. A reserved ad is checked in every run.
            assert rows.count_documents({'purchase_reserved': True}) == 1
        finally:
            rows.drop()


@pytest.mark.integration
def test_both_checks_of_one_run_are_saved_and_only_an_own_page_counts_as_read():
    from pymongo import MongoClient
    from uuid import uuid4

    uri = os.getenv('MONGODB_URI', '')
    if not uri.startswith(('mongodb://localhost:', 'mongodb://127.0.0.1:')):
        pytest.skip('Requires local MongoDB')
    from Application.cleanup import scheduled_revalidation

    with MongoClient(uri) as client:
        handler = object.__new__(MongoDBHandler)
        rows = handler.collection = client.immo_ci['own_page_' + uuid4().hex]
        rows.insert_many(willhaben_ads(1, 2))
        rows.update_one({'url': {'$regex': '-2/$'}}, {'$set': {'processed_at': time.time() - 3 * 86400}})
        page = results_page(2, (1, 'active'), (2, 'active'))
        try:
            with patch('repair_willhaben_prices.catalogue_page', return_value=page), \
                    patch('Application.scraping.willhaben_scraper.WillhabenScraper'), \
                    patch('Application.cleanup.paced_session'), \
                    patch('Application.cleanup.probe_listing', return_value='reserved') as probe:
                stats = scheduled_revalidation(handler, delay=0)
            fresh, overdue = rows.find(sort=[('url', 1)])
            assert probe.call_count == 1 and stats['saved'] == 3
            assert fresh['availability_result'] == 'active' and 'page_checked_at' not in fresh
            assert overdue['purchase_reserved'] and overdue['page_checked_at'] == overdue['availability_checked_at']
        finally:
            rows.drop()


def test_a_few_due_ads_do_not_load_every_results_page():
    _, saved, read, loaded = sweep_willhaben(willhaben_ads(1, 2), [results_page(400, (8, 'active'), (9, 'active'))])
    assert loaded == 1 and sorted(read) == ['1', '2'] and len(saved) == 2


def reread_stale(pages, urls=('1', '2', '3'), deadline=None, **kwargs):
    """Read these stale ads again with a scraper that returns `pages`. Give the counts and the saved batches."""
    scraper = MagicMock()
    scraper.scrape_single_listing.side_effect = pages
    scraper.meets_criteria.return_value = True
    mongo, saved = MagicMock(), []
    mongo.stale_purchase_urls.return_value = iter([WILLHABEN_FLAT % number for number in urls])

    def save(batch, **_):
        saved.append([ad.url.rsplit('-', 1)[1].rstrip('/') for ad in batch])
        main.scan_run['updated'] = len(batch)

    with patch.object(main, 'WillhabenScraper', return_value=scraper), \
            patch.object(main, 'save_listings_to_mongodb', side_effect=save):
        stats = main.refresh_stale_willhaben(mongo, time.monotonic() + 60 if deadline is None else deadline,
                                              limit=100, **kwargs)
    return stats, saved, scraper


def stale_flat(number, **fields):
    ad = Listing(WILLHABEN_FLAT % number, Source.WILLHABEN, title='Three rooms', bezirk='1020', area_m2=70, rooms=3,
                 price_total=300000, processed_at=time.time())
    ad.validated_url = ad.url
    vars(ad).update(fields)
    return ad


def test_stale_willhaben_ads_are_read_again_and_saved_in_batches():
    stats, saved, _ = reread_stale([stale_flat('1'), stale_flat('2'), stale_flat('3')], batch_size=2)
    assert saved == [['1', '2'], ['3']]
    assert stats == {'reread': 3, 'refreshed': 3}


def test_only_complete_exact_ads_count_as_read_again():
    pages = [None, stale_flat('2', price_total=None), stale_flat('3', validated_url=WILLHABEN_FLAT % '9')]
    stats, saved, _ = reread_stale(pages)
    assert saved == [] and stats == {'reread': 3}


def test_a_pause_keeps_the_ads_that_were_already_read_again():
    from Application.scraping.willhaben_rate import WillhabenPaused

    stats, saved, scraper = reread_stale([stale_flat('1'), WillhabenPaused('429'), stale_flat('3')])
    assert saved == [['1']] and stats['refreshed'] == 1 and scraper.scrape_single_listing.call_count == 2


def test_no_stale_ad_is_claimed_after_the_deadline():
    stats, saved, scraper = reread_stale([], deadline=time.monotonic() - 1)
    assert not stats and not saved
    scraper.scrape_single_listing.assert_not_called()


@pytest.mark.parametrize('pages, called', [
    ([results_page(2, (1, 'active'), (2, 'active'))], True), (None, False)])
def test_the_sweep_reads_stale_ads_again_only_after_willhaben_is_done(monkeypatch, pages, called):
    from Application.scraping.willhaben_rate import WillhabenPaused

    monkeypatch.setenv('STALE_REREADS_PER_RUN', '200')
    if pages is None:
        pages = [WillhabenPaused('429')]
    with patch.object(main, 'refresh_stale_willhaben', side_effect=RuntimeError('optional')) as reread:
        stats, saved, _, _ = sweep_willhaben(willhaben_ads(1, 2), pages)
    assert reread.called is called and stats['checked'] == (2 if called else 0)
    if called:
        assert reread.call_args.kwargs == {'limit': 200}


@pytest.mark.parametrize('value, limit', [(None, 0), ('', 0), ('0', 0), ('-5', 0), ('many', 0), ('200', 200), ('9999', 1200)])
def test_reading_stale_ads_again_is_off_unless_set(monkeypatch, value, limit):
    from Application.cleanup import stale_reread_limit

    monkeypatch.delenv('STALE_REREADS_PER_RUN', raising=False)
    if value is not None:
        monkeypatch.setenv('STALE_REREADS_PER_RUN', value)
    assert stale_reread_limit() == limit
    if not limit:
        with patch.object(main, 'refresh_stale_willhaben') as reread:
            stats, _, _, _ = sweep_willhaben(willhaben_ads(1, 2), [results_page(2, (1, 'active'), (2, 'active'))])
        assert stats['checked'] == 2 and not reread.called


@pytest.mark.integration
def test_same_portal_ads_keep_independent_removal_dates_and_sellers():
    from pymongo import MongoClient
    from uuid import uuid4

    uri = os.getenv('MONGODB_URI', '')
    if not uri.startswith(('mongodb://localhost:', 'mongodb://127.0.0.1:')):
        pytest.skip('Requires local MongoDB')
    with MongoClient(uri) as client:
        handler = object.__new__(MongoDBHandler)
        rows = handler.collection = client.immo_ci['agency_' + uuid4().hex]

        def save(number, agency):
            ad = Listing('https://fixture.invalid/' + str(number), Source.DERSTANDARD,
                         title='Three rooms', bezirk='1020', area_m2=70, rooms=3,
                         agency_name=agency, price_total=300000, processed_at=time.time())
            ad.validated_url = ad.url
            main.save_listings_to_mongodb([ad], uri, 'immo_ci', rows.name)
            return ad.url

        try:
            a = save(1, 'First agency')
            b = save(2, 'Second agency')
            assert rows.count_documents({}) == 2
            assert handler.mark_listing_taken(a)
            assert not rows.find_one({'url': b}).get('taken_at')
            c = save(3, 'Third agency')
            assert rows.find_one({'url': a})['taken_at']
            assert rows.find_one({'url': c})['agency_name'] == 'Third agency'
            anonymous = save(4, None)
            assert rows.find_one({'url': anonymous})['agency_name'] is None
            assert rows.find_one({'url': a})['taken_at']
            assert rows.count_documents({}) == 4
        finally:
            rows.drop()


def test_developer_relisting_starts_a_new_cycle_and_preserves_delivery():
    handler = object.__new__(MongoDBHandler)
    handler.collection = MagicMock()
    first = time.time() - 3 * 86400
    end = first + 86400
    prior = dict(_id=42, url='https://fixture.invalid/home', listing_status='taken', taken_at=end,
                 sent_to_telegram=True, first_scraped_at=first, url_is_valid=False)
    incoming = dict(url=prior['url'], coop_source='bautraeger_direct', processed_at=time.time())
    handler._replace_preserving_state(prior, incoming)
    replacement = handler.collection.replace_one.call_args.args[1]
    assert replacement['first_scraped_at'] == first
    assert replacement['listing_status'] == 'active' and replacement['sent_to_telegram']
    assert replacement['relist_events'][0]['delisted_at'] == end


@pytest.mark.parametrize('evidence', ['absent', 'wrong_url', 'missing_time', 'stale', 'invalid_time'])
def test_secondary_upsert_rejects_unverified_returns(evidence):
    handler = object.__new__(MongoDBHandler)
    rows = handler.collection = MagicMock()
    now = time.time()
    url = 'https://fixture.invalid/repost'
    rows.find_one.return_value = dict(_id=2, url=url, listing_status='taken', taken_at=now - 100,
                                      price_total=280000, source_enum='willhaben')
    incoming = dict(url=url, validated_url=url, processed_at=now, price_total=275000,
                    area_m2=60, rooms=3, bezirk='1020', source_enum='willhaben')
    if evidence == 'absent':
        incoming.pop('validated_url')
    elif evidence == 'wrong_url':
        incoming['validated_url'] += '/other'
    elif evidence == 'missing_time':
        incoming.pop('processed_at')
    elif evidence == 'stale':
        incoming['processed_at'] = now - 101
    else:
        incoming['processed_at'] = now + 86400
    assert not handler.upsert_listing_with_history(incoming)
    rows.update_one.assert_not_called()


def test_verified_photo_survives_only_the_same_ad_and_broken_image():
    from Integration.mongodb_handler import refreshed_listing

    broken = 'https://cache.willhaben.at/mmo/old.jpg'
    verified = 'https://images.example.org/flat.jpg'
    ad = dict(url='https://example.org/ad/1', image_url=verified, replaced_image_url=broken)
    for image in (broken, None, '', verified):
        ad = refreshed_listing(ad, dict(url=ad['url'], image_url=image))
        assert ad['image_url'] == verified and ad['replaced_image_url'] == broken

    fresh = 'https://cache.willhaben.at/mmo/new.jpg'
    changed = refreshed_listing(ad, dict(url=ad['url'], image_url=fresh))
    assert changed['image_url'] == fresh and not changed.get('replaced_image_url')
    repost = handle_fingerprint_match(dict(ad, listing_status='taken'),
                                      dict(url='https://example.org/ad/2', image_url=fresh), reactivate=True)
    assert repost['image_url'] == fresh and repost['replaced_image_url'] is None


@pytest.mark.integration
def test_photo_repair_cannot_overwrite_a_newer_image_or_change_listing_history():
    from uuid import uuid4
    from Integration.mongodb_handler import observation_filter

    uri = os.getenv('MONGODB_URI', '')
    if not uri.startswith(('mongodb://localhost:', 'mongodb://127.0.0.1:')):
        pytest.skip('Requires local MongoDB')
    db = MongoDBHandler(uri=uri, db_name='immo_ci', collection_name='photos_' + uuid4().hex,
                        maintain_indexes=False)
    try:
        ad = dict(url='https://example.org/ad/1', price_total=390000, processed_at=time.time(),
                  image_url='https://example.org/broken.jpg', sent_to_telegram=True)
        db.collection.insert_one(ad)
        verified = 'https://images.example.org/flat.jpg'
        for invalid in (ad['image_url'], 'http://example.org/a.jpg', 'https://[bad', 'https://example.org'):
            assert not db.repair_listing_photo(ad, invalid)
        assert not db.repair_listing_photo(dict(ad, url='https://example.org/ad/2'), verified)
        assert db.repair_listing_photo(ad, verified)
        assert db.get_listing(ad['url']) == dict(ad, image_url=verified, replaced_image_url=ad['image_url'])
        assert not db.repair_listing_photo(ad, 'https://example.org/other.jpg')
        assert not db.collection.replace_one(observation_filter(ad), ad).matched_count
        db.collection.update_one({'_id': ad['_id']}, {'$set': {'listing_status': 'taken'}})
        assert not db.repair_listing_photo(db.get_listing(ad['url']), 'https://example.org/other.jpg')
    finally:
        db.collection.drop()
        db.close()


def test_stale_replacement_cannot_erase_a_newer_observation_or_reservation():
    from Integration.mongodb_handler import observation_filter
    now = time.time()
    initial = dict(_id=1, processed_at=now, availability_checked_at=now - 30)
    for field in ('processed_at', 'availability_checked_at'):
        assert observation_filter(initial)[field] == initial[field]
    handler = object.__new__(MongoDBHandler)
    rows = handler.collection = MagicMock()
    rows.find_one.return_value = initial
    rows.replace_one.return_value.matched_count = 0
    assert handler.upsert_coop_listing(dict(url='https://fixture.invalid/1', is_genossenschaft=True,
                                           coop_source='bautraeger_direct', processed_at=now)) == 'duplicate'
    rows.replace_one.assert_called_once()


def test_willhaben_pause_preserves_partial_batch_and_continues_with_next_host():
    from concurrent.futures import ThreadPoolExecutor
    from Application.cleanup import scheduled_revalidation
    from Application.scraping.willhaben_rate import WillhabenPaused

    handler = MagicMock()
    other = {'url': 'https://other.invalid/detail/877'}
    handler.active_listing_snapshots.return_value = [
        {'url': f'https://www.willhaben.at/{i}'} for i in range(3)
    ] + [other]
    handler.record_availability.side_effect = len
    with patch('Application.cleanup.ThreadPoolExecutor', lambda **kw: ThreadPoolExecutor(max_workers=1)), \
         patch('Application.cleanup.probe_listing', side_effect=['active', WillhabenPaused(), 'reachable']) as probe:
        stats = scheduled_revalidation(handler, delay=0)
    assert stats['due'] == 4 and stats['checked'] == stats['saved'] == 2
    assert stats['active'] == stats['reachable'] == 1
    assert probe.call_count == 3 and probe.call_args.args[0] == other
    handler.record_availability.assert_called_with([(other, 'reachable', ANY)])


def test_sweep_shares_a_worker_between_hosts_before_draining_a_large_backlog():
    from concurrent.futures import ThreadPoolExecutor
    from Application.cleanup import scheduled_revalidation

    handler = MagicMock()
    handler.active_listing_snapshots.return_value = [
        {'url': f'https://large.invalid/{i}'} for i in range(120)
    ] + [{'url': 'https://small.invalid/1'}]
    handler.record_availability.side_effect = len
    checked = []

    def record(row, *_args, **_kwargs):
        checked.append(row['url'])
        return 'reachable'

    with patch('Application.cleanup.ThreadPoolExecutor', lambda **_kwargs: ThreadPoolExecutor(max_workers=1)), \
         patch('Application.cleanup.probe_listing', side_effect=record):
        stats = scheduled_revalidation(handler, delay=0)
    assert stats['due'] == stats['checked'] == stats['saved'] == len(set(checked)) == 121
    assert checked.index('https://small.invalid/1') <= 50


@pytest.mark.parametrize('code', [405, 501, 403, 429, 503])
def test_derstandard_retries_unsupported_head_but_respects_blocks_and_outages(code):
    from Application.cleanup import probe_listing

    url = 'https://immobilien.derstandard.at/detail/877'
    http = MagicMock()
    http.head.return_value = MagicMock(status_code=code, url=url)
    http.get.return_value = MagicMock(status_code=200, url=url)
    http.get.return_value.iter_content.return_value = [b'<main>Diese Anzeige wurde entfernt</main>']
    state = probe_listing(dict(url=url, source_enum='derstandard'), http, 5)
    if code in (405, 501):
        assert state == 'removed'
        http.get.assert_called_once()
        http.get.return_value.close.assert_called_once()
    else:
        assert state in ('blocked', 'unknown')
        http.get.assert_not_called()


def test_agency_names_allow_years_and_short_numbers():
    from Application.scraping.purchase_quality import advertised_agency

    for company in ('Immo 2000 GmbH', 'Century 21', 'Wien 1010 Immobilien'):
        assert advertised_agency(BeautifulSoup('', 'html.parser'), {'advertiser': {'companyName': company}}) == company
    assert advertised_agency(BeautifulSoup('', 'html.parser'), {'advertiser': {'companyName': 'Tel 123456789'}}) is None


@pytest.mark.integration
def test_low_price_cleanup_uses_purchase_evidence_and_preserves_every_ad():
    from Project.cleanup_derstandard_issues import cleanup_price_on_request
    from pymongo import MongoClient
    from uuid import uuid4

    uri = os.getenv('MONGODB_URI', '')
    if not uri.startswith(('mongodb://localhost:', 'mongodb://127.0.0.1:')):
        pytest.skip('Requires local MongoDB')
    with MongoClient(uri) as client:
        handler = object.__new__(MongoDBHandler)
        rows = handler.collection = client.immo_ci['low_price_' + uuid4().hex]
        base = dict(source_enum='derstandard', processed_at=time.time(), price_total=9000)
        try:
            rows.insert_many([dict(base, url='bad', area_m2=70), dict(base, url='plausible', area_m2=8),
                              dict(base, url='rental', area_m2=70, is_genossenschaft=True, coop_source='bautraeger_direct'),
                              dict(base, url='closed', area_m2=70, listing_status='taken')])
            assert cleanup_price_on_request(handler) == 1
            assert rows.count_documents({}) == 4
            assert rows.find_one({'url_is_valid': False})['url'] == 'bad'
            assert cleanup_price_on_request(handler) == 0
        finally:
            rows.drop()


def test_expired_sweep_budget_starts_no_checks_on_any_host():
    from Application.cleanup import scheduled_revalidation

    handler = MagicMock()
    handler.active_listing_snapshots.return_value = [{'url': f'https://host{i}.invalid/1'} for i in range(8)]
    with patch('Application.cleanup.probe_listing') as probe:
        stats = scheduled_revalidation(handler, budget_seconds=0)
    assert stats['due'] == 8 and stats['checked'] == 0
    probe.assert_not_called()
    handler.record_availability.assert_not_called()


def test_report_uses_active_profile_and_only_explicit_limits_before_sampling():
    handler = object.__new__(MongoDBHandler)
    handler.client = MagicMock()
    handler.db = MagicMock()
    row = dict(bezirk='1220', title='Donaustadt Altbau', area_m2=80, score=39,
               scores={'bank_loan_ready': 75}, scores_version=SCORES_VERSION, price_total=400001, processed_at=time.time())
    handler.db.listings.find.return_value = [row]
    options = dict(profile='bank_loan_ready', exclude_recently_sent=False, min_score=40)
    for price in (400000, 400001):
        row['price_total'] = price
        for monthly in (2500, 2501):
            row['betriebskosten'] = monthly - price * 1.10 * .80 * .00383
            result = handler.get_top_listings(**options)
            assert result and result[0]['score'] == 75
            assert filter_valid_listings(result) == result
            capped = handler.get_top_listings(**options, max_price=400000, max_monthly=2500)
            assert bool(capped) == (price == 400000 and monthly == 2500)
    assert 'score' not in str(handler.db.listings.find.call_args.args[0])
    row.update(score=80, scores={'bank_loan_ready': 39})
    assert not handler.get_top_listings(**options)


def _local_mongo():
    from pymongo import MongoClient

    uri = os.getenv('MONGODB_URI', '')
    if not uri.startswith(('mongodb://localhost:', 'mongodb://127.0.0.1:')):
        pytest.skip('Requires local MongoDB')
    return MongoClient(uri)


@pytest.mark.integration
def test_report_reads_more_ads_than_the_server_may_sort():
    from pymongo.errors import OperationFailure
    from uuid import uuid4

    # Production sorts at most 32 MB and never on disk. Use a lower limit here to keep the data small.
    production = {'internalQueryMaxBlockingSortMemoryUsageBytes': 1_000_000, 'allowDiskUseByDefault': False}
    with _local_mongo() as client:
        handler = object.__new__(MongoDBHandler)
        handler.client, handler.db = client, client['immo_ci_' + uuid4().hex]
        handler.db.listings.insert_many([
            dict(url=f'https://example.test/{n}', property_id=f'home:{n}', title='Wohnung', bezirk='1220',
                 area_m2=80, rooms=3, price_total=360000, processed_at=time.time(), source_enum='willhaben',
                 score=75, scores={'bank_loan_ready': 75}, scores_version=SCORES_VERSION, raw='x' * 10_000)
            for n in range(150)])
        original = {name: client.admin.command('getParameter', 1, **{name: 1})[name] for name in production}
        try:
            for name, value in production.items():
                client.admin.command('setParameter', 1, **{name: value})
            with pytest.raises(OperationFailure, match='memory limit'):
                list(handler.db.listings.find().sort('source_enum', 1))
            for profile in ('default', 'bank_loan_ready'):
                assert len(handler.get_top_listings(limit=200, profile=profile, exclude_recently_sent=False)) == 150
        finally:
            for name, value in original.items():
                client.admin.command('setParameter', 1, **{name: value})
            client.drop_database(handler.db.name)


@pytest.mark.integration
def test_report_reads_ads_in_the_order_the_server_sorted_them():
    from bson import Decimal128, Int64, ObjectId
    from uuid import uuid4

    now = time.time()
    day = datetime(2026, 12, 20, 5)
    missing = object()
    checks = [missing, None, float('nan'), float('-inf'), -1, 0, 5, 5.0, 5.5, Int64(2**53 + 1), float(2**53),
              Decimal128('5.25'), Decimal128('NaN'), '', '2026-12-20', 'Z', 'ä', '\U0001f3e0', False, True, ObjectId(),
              day, day + timedelta(milliseconds=1), datetime(1969, 1, 1)]
    rows = []
    for source in (missing, None, 'willhaben', 'derstandard', 'Willhaben', 7, True):
        for checked in checks:
            for key in (ObjectId(), f'id-{len(rows)}', len(rows)):  # Same source and check time: _id decides.
                row = dict(_id=key, processed_at=now, area_m2=80, price_total=360000, source_enum=source,
                           price_checked_at=checked)
                rows.append({field: value for field, value in row.items() if value is not missing})
    with _local_mongo() as client:
        handler = object.__new__(MongoDBHandler)
        handler.client, handler.db = client, client['immo_ci_' + uuid4().hex]
        try:
            handler.db.listings.insert_many(rows[::2] + rows[1::2])
            expected = [row['_id'] for row in handler.db.listings.find().sort(
                [('source_enum', 1), ('price_checked_at', -1), ('_id', -1)])]
            with patch('Integration.mongodb_handler.distinct_purchases', return_value=[]) as distinct:
                handler.get_top_listings(exclude_recently_sent=False)
            assert [row['_id'] for row in distinct.call_args.args[0]] == expected
        finally:
            client.drop_database(handler.db.name)


@pytest.mark.parametrize('failed, code', [(True, 1), (False, 0)])
def test_top5_fails_when_the_query_fails_but_not_when_nothing_matches(monkeypatch, tmp_path, failed, code):
    from pymongo.errors import OperationFailure

    handler = object.__new__(MongoDBHandler)
    handler.client = handler.db = handler.collection = MagicMock()
    find = handler.db.listings.find
    find.return_value = MagicMock()
    find.return_value.__iter__.side_effect = OperationFailure('Sort exceeded memory limit') if failed else lambda: iter([])
    # The previous server-side sort fails or finds nothing in the same way.
    find.return_value.sort.return_value = find.return_value
    config = {'telegram': {'telegram_main': {'bot_token': 'test', 'chat_id': 'test'}}}
    monkeypatch.chdir(tmp_path)
    monkeypatch.setattr(sys, 'argv', ['run_top5.py', '--weekly'])
    with (patch('Application.helpers.utils.load_config', return_value=config),
          patch('Application.scoring.set_buyer_profile'),
          patch('Integration.mongodb_handler.MongoDBHandler', return_value=handler),
          patch('Integration.telegram_bot.TelegramBot') as bot,
          pytest.raises(SystemExit) as stopped):
        runpy.run_path(str(ROOT / 'Project/run_top5.py'), run_name='__main__')
    assert stopped.value.code == code
    find.assert_called_once()
    assert [call[0] for call in bot.return_value.method_calls] == ['test_connection']


@pytest.mark.parametrize('case, code, events', [
    ('works', 0, ['mark', 'send']),
    ('weekly', 0, ['send']),  # It may repeat homes, so it leaves the markers alone.
    ('weekly, not sent', 1, ['send']),
    ('no writes', 1, ['mark', 'restore']),
    ('writes stop after sending', 0, ['mark', 'send']),
    ('not sent', 1, ['mark', 'send', 'restore']),
    ('not sent, writes stop', 1, ['mark', 'send', 'restore']),
])
def test_top5_marks_homes_before_sending_them(monkeypatch, tmp_path, case, code, events):
    from pymongo.errors import OperationFailure

    blocked = OperationFailure('you are over your space quota', 8000)
    home = dict(url='https://example.test/1', title='Wohnung', bezirk='1220', area_m2=80, rooms=3, score=75,
                price_total=360000, source_enum='willhaben', processed_at=time.time(), sent_to_telegram_at=5.0)
    seen = []
    handler = object.__new__(MongoDBHandler)
    handler.client = handler.db = MagicMock()
    handler.collection = MagicMock()
    handler.get_top_listings = MagicMock(return_value=[home])

    def write(event, stopped):
        def run(*args, **kwargs):
            seen.append(event)
            if stopped:
                raise blocked
            return MagicMock(matched_count=1)
        return run

    def send(**kwargs):
        seen.append('send')
        assert [row['url'] for row in kwargs['listings']] == [home['url']]
        if case.endswith('stop after sending'):
            handler.collection.update_many.side_effect = write('late write', True)
        return 'not sent' not in case

    handler.collection.update_many.side_effect = write('mark', case == 'no writes')
    handler.collection.bulk_write.side_effect = write('restore', case in ('no writes', 'not sent, writes stop'))
    config = {'telegram': {'telegram_main': {'bot_token': 'test', 'chat_id': 'test'}}}
    monkeypatch.chdir(tmp_path)
    monkeypatch.setattr(sys, 'argv', ['run_top5.py'] + ['--weekly'] * case.startswith('weekly'))
    with (patch('Application.helpers.utils.load_config', return_value=config),
          patch('Application.scoring.set_buyer_profile'),
          patch('Application.helpers.listing_validator.validate_url', return_value=True),
          patch('Integration.mongodb_handler.MongoDBHandler', return_value=handler),
          patch('Integration.telegram_bot.TelegramBot') as bot,
          pytest.raises(SystemExit) as stopped):
        bot.return_value.send_top_listings.side_effect = send
        runpy.run_path(str(ROOT / 'Project/run_top5.py'), run_name='__main__')
    assert (stopped.value.code, seen) == (code, events)
    if 'restore' in events:
        undo = handler.collection.bulk_write.call_args.args[0][0]
        marked_at = handler.collection.update_many.call_args.args[1]['$set']['sent_to_telegram_at']
        assert undo._filter == {'url': home['url'], 'sent_to_telegram_at': marked_at}
        assert undo._doc == {'$set': {'sent_to_telegram_at': 5.0}, '$unset': {'sent_to_telegram': ''}}


@pytest.mark.integration
def test_restoring_sent_markers_puts_back_what_was_read():
    from pymongo.errors import AutoReconnect
    from uuid import uuid4

    before = [dict(_id=1, url='a', sent_to_telegram=True, sent_to_telegram_at=5.0), dict(_id=2, url='b'),
              dict(_id=3, url='c', sent_to_telegram=False, sent_to_telegram_at=None)]
    with _local_mongo() as client:
        handler = object.__new__(MongoDBHandler)
        db = client['immo_ci_' + uuid4().hex]
        handler.collection = db.listings
        try:
            db.listings.insert_many([dict(row) for row in before])
            marked_at = handler.mark_listings_sent(before)
            assert db.listings.count_documents({'sent_to_telegram': True, 'sent_to_telegram_at': marked_at}) == 3
            handler.restore_sent_markers(before, marked_at)
            assert list(db.listings.find().sort('_id', 1)) == before

            # Another process marked one of them in the meantime. That marker stays.
            marked_at = handler.mark_listings_sent(before)
            db.listings.update_one({'_id': 2}, {'$set': {'sent_to_telegram_at': marked_at + 1}})
            handler.restore_sent_markers(before, marked_at)
            assert db.listings.find_one({'_id': 2})['sent_to_telegram_at'] == marked_at + 1
            db.listings.update_one({'_id': 2}, {'$unset': {'sent_to_telegram': '', 'sent_to_telegram_at': ''}})

            # The marker was saved but the answer got lost: the homes must not stay hidden.
            update = handler.collection.update_many

            def lose_answer(*args):
                update(*args)
                raise AutoReconnect('connection closed')

            handler.collection = MagicMock(update_many=lose_answer, bulk_write=db.listings.bulk_write)
            with pytest.raises(AutoReconnect):
                handler.mark_listings_sent(before)
            assert list(db.listings.find().sort('_id', 1)) == before
        finally:
            client.drop_database(db.name)


def test_report_stops_when_it_cannot_tell_what_was_already_sent():
    from pymongo.errors import OperationFailure

    handler = object.__new__(MongoDBHandler)
    handler.client = handler.db = MagicMock()
    handler.collection = MagicMock()
    handler.collection.find.side_effect = OperationFailure('unavailable')
    with pytest.raises(OperationFailure):
        handler.get_top_listings(exclude_recently_sent=True)
    handler.db.listings.find.assert_not_called()


def test_outreach_query_failure_is_not_an_empty_result():
    from pymongo.errors import OperationFailure

    handler = object.__new__(MongoDBHandler)
    handler.client = handler.db = MagicMock()
    query = handler.db.listings.find.return_value.sort.return_value.limit
    query.return_value = []
    assert handler.get_top_listings(profile=None, exclude_recently_sent=False) == []
    query.side_effect = OperationFailure('unavailable')
    with pytest.raises(OperationFailure):
        handler.get_top_listings(profile=None, exclude_recently_sent=False)


def test_top5_routes_past_the_underground_tram_to_the_u1():
    from Application.purchase_ranking import rank_purchases

    home = dict(bezirk='1040', address='Seisgasse 18/18, 1040 Wien')
    rank_purchases([home], {})
    metro = home['ranking']['access'][0]
    assert metro['kind'] == 'metro' and 'U1' in metro['name'] and 'Hauptbahnhof' in metro['name']
    assert 7 < metro['minutes'] < 10


def test_top5_uses_the_verified_living_area_only_for_the_matching_weighted_measurement():
    handler = object.__new__(MongoDBHandler)
    handler.client = handler.db = MagicMock()
    ad = dict(property_id='derstandard:15279310', area_m2=140.34, price_total=1235700, bezirk='1190',
              title='Maisonette', score=70, rooms=4, price_per_m2=8805, processed_at=time.time())
    other = dict(ad, property_id='another-flat')
    find = handler.db.listings.find
    find.return_value = [ad, other]
    home, neighbour = handler.get_top_listings(exclude_recently_sent=False)
    assert home['area_m2'] == 124.71
    assert home['price_per_m2'] == pytest.approx(1235700 / 124.71)
    assert neighbour['area_m2'] == ad['area_m2'] == 140.34
    find.return_value = [dict(ad, area_m2=126)]
    assert handler.get_top_listings(exclude_recently_sent=False)[0]['area_m2'] == 126
    find.return_value = MagicMock()
    find.return_value.sort.return_value.limit.return_value = [ad]
    assert handler.get_top_listings(profile=None, exclude_recently_sent=False)[0]['area_m2'] == 140.34


@pytest.mark.parametrize('evidence, expected', [
    ({'property_id': 'derstandard:15279293'}, 94.38),
    ({'purchase_description': '94,38 m² Wohnnutzfläche • 7,54 m² Freifläche'}, 94.38),
    ({'description': 'Wohnfläche 94,38 m²', 'free_area_m2': 7.54}, 94.38),
    ({'description': 'Balkon: 7,54 m²\nWohnfläche: 94,38 m²\nGewichtete Wohnfläche: 98,15 m²'}, 94.38),
    ({'description': 'Balkon – 7,54 m²\nWohnfläche 94,38 m²\nGewichtete Wohnfläche: 98,15 m²'}, 94.38),
    ({'description': 'Kellerabteil: 7,54 m² Wohnfläche 94,38 m² | Gewichtete Fläche 98,15 m²'}, 94.38),
    ({'description': 'Wohnfläche: 86,20 m² | Laut Nutzwertgutachten: 94,38 m² Wohnfläche | Gewichtete Fläche: 98,15 m²'}, 98.15),
    ({'description': 'Wohnfläche: 94,38 m²\nBalkon: 7,54 m²'}, 94.38),
    ({'description': 'Wohnfläche: 90.15 m2, Terrasse (32 m²)'}, 90.15),
    ({'description': 'Gewichtete Fläche 98,15 m² | Wohnfläche 86,20 m²'}, 86.20),
    ({'description': 'Nutzfläche: 94,38 m², Balkon 7,54 m²'}, 98.15),
    ({'description': '94,38 m² Wohnfläche, 7,54 m² Keller'}, 98.15),
    ({'description': '94,38 m² Wohnfläche, 8 m² Terrasse'}, 98.15),
    ({'description': 'Wohnfläche: 94,38 m². Gewichtete Wohnfläche: 99 m². Balkon: 7,54 m²'}, 98.15),
    ({'description': 'Wohnfläche 94,38 m² oder Wohnfläche 80 m², Terrasse 7,54 m²'}, 98.15),
    ({'description': 'Wohnungen von 56 bis 94,38 m² Wohnfläche, 7,54 m² Balkon'}, 98.15),
    ({'description': '94,38 m² Wohnfläche, 7,54 m² Balkon', 'is_genossenschaft': True}, 98.15),
    # Publishers add a loggia in full and a balcony by half.
    ({'description': '95,61 m² reine Wohnfläche + eine 2,54 m² große Loggia'}, 95.61),
    ({'description': 'Wohnung mit ca. 90,23 m² Wohnfläche zzgl. ca. 9,13 m² Balkon + ca. 3,36 m² Loggia'}, 90.23),
    ({'description': 'Wohnung mit 94,38 m² Wohnfläche und einer 3,77 m² großen, hofseitigen Loggia'}, 94.38),
    ({'description': 'Wohnfläche: ca. 94,38 m² Nutzfläche: ca. 98,15 m² Loggia: ca. 3,77 m²'}, 94.38),
    ({'description': 'Wohnungen von 37 bis 100 m². Top 15 mit ca. 90,23 m² Wohnfläche zzgl. ca. 9,13 m² Balkon + ca. 3,36 m² Loggia'}, 90.23),
    ({'description': '94,38 m² Wohnfläche und eine 3,77 m² große, hofseitig ausgerichtete Loggia'}, 94.38),
    ({'description': 'Wohnfläche ca. 94,38\u00a0m², Loggia 3,77\u00a0m²'}, 94.38),
    ({'description': 'Garten von 12 bis 90,23 m². Wohnfläche: 90,23 m², Wohnfläche: 94,38 m², Loggia: 3,77 m²'}, 98.15),
    ({'description': '94,38 m² Wohnfläche, 3,77 m² Balkon'}, 98.15),
    ({'description': 'ca. 94 m² Wohnfläche, ca. 4 m² Loggia'}, 98.15),
    ({'description': '94,38 m² Wohnfläche, 3,77 m² Loggia, 5 m² Loggia'}, 98.15),
])
def test_purchase_living_area_needs_agreeing_unit_evidence(evidence, expected):
    from Application.purchase_ranking import with_verified_living_area

    ad = dict(area_m2=98.15, price_total=790700, price_per_m2=790700 / 98.15, **evidence)
    home = with_verified_living_area(ad)
    assert home['area_m2'] == expected
    assert home['price_per_m2'] == pytest.approx(790700 / expected)
    assert ad['area_m2'] == 98.15


def test_top5_all_districts_private_preferences_and_warnings_without_delivery():
    from Application.helpers.geocoding import geocode_listing
    from Integration.telegram_bot import TelegramBot

    rows = [dict(_id=str(n), title=f'Wohnung {n}', bezirk=str(1000 + n * 10), area_m2=80,
                 rooms=3, price_total=360000, processed_at=time.time(), score=1,
                 scores={'bank_loan_ready': 75}, scores_version=SCORES_VERSION)
            for n in range(1, 24)]
    row = rows[1]
    row['address'] = 'Taborstraße 9, 1020 Wien'
    pin = geocode_listing(dict(row))['coordinates']
    entrance = f"{pin['lat']:.6f},{pin['lon']:.6f}"
    row['environmental_evidence'] = [dict(kind='traffic', confirmed=True, level='severe',
        source='Test survey', date='2026-01-02', entrance=entrance)]
    handler = object.__new__(MongoDBHandler)
    handler.client = MagicMock()
    handler.db = MagicMock()
    handler.db.listings.find.return_value = rows
    options = dict(limit=30, min_score=0, exclude_recently_sent=False)
    for profile in ('default', 'bank_loan_ready'):
        results = handler.get_top_listings(**options, profile=profile)
        assert {home['bezirk'] for home in results} == {home['bezirk'] for home in rows}
        if profile == 'bank_loan_ready':
            bank = next(home for home in results if home['bezirk'] == '1020')
            assert bank['score'] == 75 and bank['location_evidence']['surroundings']['lost'] == 10
        limited = handler.get_top_listings(**options, profile=profile, excluded_districts=['2'])
        assert len(limited) == 22 and all(home['bezirk'] != '1020' for home in limited)
    results = handler.get_top_listings(**options, location_preferences={
        'districts': {'1020': 0}, 'graetzl': {'203': 15}, 'addresses': {'1': 'Schottengasse 1'}})
    verified = next(home for home in results if home['bezirk'] == '1020')
    assert verified['ranking']['preference'] == 15
    assert verified['ranking']['surroundings']['lost'] == 10
    assert verified['ranking']['access'][0]['minutes'] > 0
    assert verified['score'] == verified['ranking']['score']
    provisional = next(home for home in results if home['bezirk'] == '1010')
    assert provisional['ranking']['verification'] == 'Address needs verification'
    # Capture the actual report text at the transport boundary.
    bot = object.__new__(TelegramBot)
    bot.send_message = MagicMock(return_value=True)
    with patch('Integration.telegram_bot.smart_sleep'):
        assert bot.send_top_listings([verified, provisional, bank])
    messages = [call.args[0] for call in bot.send_message.call_args_list]
    assert '🔴 Traffic · 10 point impact' in messages[1]
    assert 'Address needs verification' in messages[2]
    assert 'Score: 75' in messages[3] and '🔴 Traffic · 10 point impact' in messages[3]
    assert 'Location ranking only · bank score unchanged' in messages[3]


def test_willhaben_buyers_read_the_body_and_keep_it_on_headline_only_refresh():
    from Application.scraping.purchase_quality import willhaben_purchase_body
    body = willhaben_purchase_body({
        'DESCRIPTION': ['<p>Fertigstellung Q4 2028</p><p>Eigennutzer: <b>€ 274.800</b></p>'],
        'ADDITIONAL_COST/FEE': ['3 % zzgl. USt.'],
        'CONTACT': ['Not in purchase description'],
    })
    assert body.splitlines() == ['Fertigstellung Q4 2028', 'Eigennutzer: € 274.800', 'Provision: 3 % zzgl. USt.']
    fields = purchase_tenure_fields({'purchase_description': body}, {'title': 'Maja', 'description': 'Maja'})
    assert fields['purchase_description'] == body


def test_dibeo_matches_the_uncut_ad_and_ignores_related_units_and_contact_fields():
    from Application.scraping.purchase_quality import dibeo_purchase_body
    from bs4 import BeautifulSoup
    source = """<link rel="canonical" href="https://www.dibeo.at/expose/1234">
    <div class="article-description-text">Vorschau...</div>
    <script id="ng-state" type="application/json">{
      "a":{"b":{"realEstate":{"id":999,"description":"Fremde Wohnung"}}},
      "b":{"b":{"realEstate":{"id":1234,"description":"Vorschau. Unbefristet vermietet.",
      "adFields":{"contact":{"firstName":"Agent"},"description":{"otherInfo":"Baurecht"}}}}}
    }</script>"""
    assert dibeo_purchase_body(BeautifulSoup(source, 'html.parser')) == 'Vorschau. Unbefristet vermietet.\nBaurecht'
    assert dibeo_purchase_body(BeautifulSoup(source.replace('/1234', '/1111'), 'html.parser')) is None


def test_dibeo_unit_facts_do_not_infer_an_attic_level_or_heat_source_from_hwb():
    from types import SimpleNamespace
    from Application.rating_calculator import calculate_all_ratings
    from Application.scraping.purchase_quality import set_advertised_details
    from Application.scraping.immo_kurier_scraper import ImmoKurierScraper
    from bs4 import BeautifulSoup
    source = """<link rel="canonical" href="https://www.dibeo.at/expose/1234">
    <div data-testid="heating-demand">29,2</div><h1>Dachgeschoss</h1>
    <script id="ng-state" type="application/json">{
     "b":{"b":{"realEstate":{"id":1234,"equipment":{"elevator":true},
       "openSpace":{"terraceCount":1},"advantages":{"commissionFree":true},"availableNow":true}}}
    }</script>"""
    soup = BeautifulSoup(source, 'html.parser')
    listing = SimpleNamespace(title='Dachgeschoss')
    set_advertised_details(listing, soup)
    assert listing.lift_present and listing.is_provisionsfrei and listing.balcony_terrace
    assert calculate_all_ratings(vars(listing))['balcony_terrace'] is True
    assert listing.available_from == 'sofort'
    scraper = object.__new__(ImmoKurierScraper)
    assert scraper.extract_heating(soup) is None
    assert scraper.extract_floor_level(soup) is None


@pytest.mark.parametrize('facts,expected', [
    ({}, None),
    ({'balcony_terrace': False, 'title': 'Wohnung mit Balkon'}, False),
    ({'special_features': ['Loggia: nein']}, False),
    ({'purchase_description': 'Wohnung mit Loggia'}, True),
    ({'description': 'Kein Balkon, aber eine Terrasse'}, True),
    ({'is_genossenschaft': True}, False),
])
def test_batch_preserves_balcony_disclosures_and_leaves_silent_sales_unknown(facts, expected):
    from Application.rating_calculator import calculate_all_ratings
    assert calculate_all_ratings(facts)['balcony_terrace'] is expected


def test_house_refresh_keeps_the_oldest_recorded_sighting_for_legacy_and_new_homes():
    from bson import ObjectId
    from pymongo import MongoClient

    uri = os.getenv('MONGODB_URI', '')
    if not uri.startswith(('mongodb://localhost:', 'mongodb://127.0.0.1:')):
        pytest.skip('Requires local MongoDB')
    with MongoClient(uri) as client:
        rows = client.immo_ci['houses_' + str(ObjectId())]
        handler = object.__new__(MongoDBHandler)
        handler.db = {'vienna_houses': rows}
        now = time.time()
        homes = [dict(url=f'https://www.findmyhome.at/{n}', title='$Haus', price_total=390000,
                      area_m2=95, processed_at=now) for n in (100001, 100002)]
        try:
            rows.insert_one({'_id': homes[0]['url'], 'processed_at': now - 86400})
            for when in (now, now + 60):
                assert handler.save_homes('vienna_houses', [dict(h, processed_at=when) for h in homes]) == 2
            old, new = rows.find().sort('_id')
            assert old['first_scraped_at'] == now - 86400 and old['first_seen_estimated']
            assert new['first_scraped_at'] == now and not new.get('first_seen_estimated')
            assert old['processed_at'] == new['processed_at'] == now + 60
            assert old['title'] == new['title'] == '$Haus'
        finally:
            rows.drop()


def test_targeted_refresh_accepts_only_a_bounded_set_of_ids():
    from bson import ObjectId
    from refresh_purchase_details import listing_ids

    a, b = ObjectId(), ObjectId()
    assert listing_ids(f'{a}, {b} {a}') == [a, b]
    for value in (' ', 'https://www.dibeo.at/expose/123', ' '.join(str(ObjectId()) for _ in range(61))):
        with pytest.raises(ValueError):
            listing_ids(value)


def test_targeted_refresh_requires_an_exact_fresh_sale_with_unchanged_price_and_area():
    from copy import copy

    url = 'https://www.dibeo.at/expose/1234567'
    row = dict(url=url, source_enum='immo_kurier', processed_at=time.time() - 300, rooms=2,
               price_total=230000, area_m2=70)
    ad = Listing(url, Source.IMMO_KURIER, title='Wohnung', processed_at=time.time(),
                 price_total=230000, area_m2=70, rooms=2, purchase_description='Unbefristet vermietet')
    ad.validated_url = url
    handler = object.__new__(MongoDBHandler)
    collection = handler.collection = MagicMock()
    for change in (dict(validated_url=None), dict(url=url + '1'), dict(source='willhaben'), dict(rooms=3),
                   dict(title='*** RESERVIERT *** Wohnung'), dict(price_total=None, price_on_request=True),
                   dict(price_total=240000), dict(area_m2=45), dict(is_genossenschaft=True),
                   dict(processed_at=row['processed_at']), dict(purchase_description=None, description='Wohnung')):
        invalid = copy(ad)
        vars(invalid).update(change)
        assert not handler.refresh_purchase_details(row, invalid)
    collection.update_one.assert_not_called()
    assert handler.refresh_purchase_details(row, ad)
    match, update = collection.update_one.call_args.args
    assert match['price_total'] == 230000 and match['url'] == url
    assert update['$set']['first_scraped_at'] == row['processed_at']
    assert update['$set']['purchase_description'] == 'Unbefristet vermietet'
    assert not {'price_history', 'property_id', 'price_total', 'listing_status'} & update['$set'].keys()
    unpriced = dict(row, price_total=None, price_on_request=True)
    assert not handler.refresh_purchase_details(unpriced, ad)
    ad.price_total, ad.price_on_request = None, True
    assert handler.refresh_purchase_details(unpriced, ad)


def test_targeted_refresh_skips_withdrawals_unsupported_sources_and_concurrent_changes():
    from bson import ObjectId
    from pymongo import MongoClient
    from refresh_purchase_details import refresh

    uri = os.getenv('MONGODB_URI', '')
    if not uri.startswith(('mongodb://localhost:', 'mongodb://127.0.0.1:')):
        pytest.skip('Requires local MongoDB')
    with MongoClient(uri) as client:
        handler = object.__new__(MongoDBHandler)
        rows = handler.collection = client.immo_ci['selected_' + str(ObjectId())]
        url = 'https://www.dibeo.at/expose/1234567'
        base = dict(url=url, source_enum='immo_kurier', processed_at=time.time() - 1200, price_total=200000, area_m2=50,
                    price_history=[{'price_total': 220000}], first_scraped_at=time.time() - 86400)
        try:
            ids = rows.insert_many([base, dict(base, listing_status='taken'), dict(base, is_genossenschaft=True),
                                    dict(base, url='https://invalid.example/1'), dict(base, url=url + '8'),
                                    dict(base, url='https://immobilien.derstandard.at/detail/123', source_enum='derstandard'),
                                    dict(base, url=url + '9')]).inserted_ids

            def read(link):
                if link == url + '8':
                    rows.update_one({'url': link}, {'$set': {'listing_status': 'taken'}})
                ad = Listing(link, 'immo_kurier', price_total=200000, area_m2=50,
                             processed_at=time.time(), purchase_description='Fertigstellung Q4 2028',
                             available_from='Q4 2028', monthly_charges_eur=145)
                ad.validated_url = link
                return ad

            with patch('refresh_purchase_details.time.sleep'), patch('refresh_purchase_details.reader') as reader:
                reader.return_value.blocked = False
                reader.return_value.scrape_single_listing.side_effect = read
                stats = refresh(handler, ids[:-1])
            assert stats['attempted'] == 2 and stats['updated'] == 1
            assert rows.count_documents({'purchase_description': {'$exists': True}}) == 1
            updated = rows.find_one({'_id': ids[0]})
            assert updated['available_from'] == 'Q4 2028' and updated['monthly_charges_eur'] == 145
            for key in ('price_total', 'price_history', 'first_scraped_at'):
                assert updated[key] == base[key]
        finally:
            rows.drop()


def test_targeted_refresh_requires_findmyhome_removal_notice_at_the_exact_url():
    from refresh_purchase_details import refresh

    url = 'https://www.findmyhome.at/5483303'
    row = dict(_id='chosen', source_enum='findmyhome', url=url)
    notice = '<h1>404 – Die gesuchte Immobilie ist leider weg.</h1>'.encode()
    for status, body, final, building, extra, removed in [
        (404, notice, url, False, {}, True),
        (410, notice, url, False, {}, False),
        (404, notice, url + '1', False, {}, False),
        (404, b'<h1>Page not found</h1>', url, False, {}, False),
        (200, notice, url, False, {}, False),
        (403, notice, url, False, {}, False),
        (429, notice, url, False, {}, False),
        (503, notice, url, False, {}, False),
        (404, notice, url, True, {}, False),
        (404, notice, url, False, {'builder_url': url + '2'}, False),
        (404, notice, url, False, {'purchase_reserved': True}, False),
    ]:
        handler = MagicMock()
        handler.selected_purchase_snapshots.return_value = [dict(row, **extra)]
        handler.record_availability.return_value = 1
        response = requests.Response()
        response.status_code, response._content, response.url = status, body, final
        with patch('refresh_purchase_details.time.sleep'), patch('requests.Session.get', return_value=response):
            stats = refresh(handler, [row['_id']], include_building=building)
        assert stats['withdrawn'] == handler.record_availability.call_count == int(removed)
        assert stats['unreadable'] == int(not removed)
        if removed:
            handler.record_availability.assert_called_once_with([(row, 'removed', ANY)])


def test_targeted_findmyhome_withdrawal_preserves_history_and_respects_new_observations():
    from bson import ObjectId
    from pymongo import MongoClient
    from refresh_purchase_details import refresh

    uri = os.getenv('MONGODB_URI', '')
    if not uri.startswith(('mongodb://localhost:', 'mongodb://127.0.0.1:')):
        pytest.skip('Requires local MongoDB')
    with MongoClient(uri) as client:
        handler = object.__new__(MongoDBHandler)
        rows = handler.collection = client.immo_ci['removed_' + str(ObjectId())]
        base = dict(source_enum='findmyhome', processed_at=time.time() - 300, price_total=345500,
                    price_history=[{'price_total': 365500}], first_scraped_at=time.time() - 86400)
        url = 'https://www.findmyhome.at/548330'

        def fetch(link, **kwargs):
            if link == url + '2':
                rows.update_one({'url': link}, {'$set': {'processed_at': time.time()}})
            if link == url + '3':
                raise requests.Timeout()
            return MagicMock(status_code=404, url=link, content=b'<h1>404 - Die gesuchte Immobilie ist leider weg.</h1>')

        try:
            ids = rows.insert_many([dict(base, url=url + i) for i in '123']).inserted_ids
            with patch('refresh_purchase_details.time.sleep'), patch('requests.Session.get', side_effect=fetch):
                stats = refresh(handler, ids)
            assert stats['withdrawn'] == stats['unreadable'] == 1
            assert rows.count_documents({'listing_status': 'taken'}) == 1
            gone = rows.find_one({'url': url + '1'})
            assert gone['offline_reason'] == 'removed' and gone['url_is_valid'] is False
            assert all(gone[key] == value for key, value in base.items())
        finally:
            rows.drop()


def test_building_refresh_stops_after_two_consecutive_network_failures():
    from refresh_purchase_details import refresh

    handler = MagicMock()
    handler.selected_purchase_snapshots.return_value = [
        dict(source_enum='immo_kurier', url=f'https://www.dibeo.at/expose/{1234500 + i}') for i in range(6)
    ]
    with patch('refresh_purchase_details.time.sleep'), patch('requests.Session.get', side_effect=requests.Timeout()) as get:
        stats = refresh(handler, ['seed'], include_building=True)
    assert get.call_count == stats['attempted'] == 2 and not stats['updated']


def test_building_refresh_checks_each_current_unit_separately_and_keeps_the_limit():
    from bson import ObjectId
    from pymongo import MongoClient
    from refresh_purchase_details import refresh

    uri = os.getenv('MONGODB_URI', '')
    if not uri.startswith(('mongodb://localhost:', 'mongodb://127.0.0.1:')):
        pytest.skip('Requires local MongoDB')
    with MongoClient(uri) as client:
        handler = object.__new__(MongoDBHandler)
        rows = handler.collection = client.immo_ci['building_' + str(ObjectId())]
        now = time.time()
        base = dict(source_enum='immo_kurier', address='Traisengasse 20-22, 1200 Wien', bezirk='1200',
                    price_total=302100, area_m2=47, processed_at=now - 100)
        url = 'https://www.dibeo.at/expose/'
        try:
            homes = [base, dict(base, address='Traisengasse 20-22 Top 7, 1200 Wien', price_total=331200, bezirk='20'),
                     dict(base, address='Traisengasse 20-220, 1200 Wien'), dict(base, bezirk='1210'),
                     dict(base, source_enum='wohnnet'), dict(base, listing_status='taken'),
                     dict(base, processed_at=now - 9 * 86400), dict(base, address='Traisengasse, 1200 Wien')]
            ids = rows.insert_many([dict(h, url=url + str(1234500 + i)) for i, h in enumerate(homes)]).inserted_ids
            invalid = rows.insert_one(dict(base, url='https://www.dibeo.at/search')).inserted_id
            assert handler.selected_purchase_snapshots([invalid], include_building=True) == []
            reserved = rows.insert_one(dict(base, url=url + '4567889', purchase_reserved=True)).inserted_id
            assert handler.selected_purchase_snapshots([reserved], include_building=True) == []
            rows.insert_one(dict(base, address='Traisengasse 20-22, 1210 Wien', url=url + '4567890'))
            assert len(handler.selected_purchase_snapshots(ids[:1])) == 1
            assert len(handler.selected_purchase_snapshots(ids[-1:], include_building=True)) == 1
            with pytest.raises(ValueError):
                handler.selected_purchase_snapshots(ids[:2], include_building=True)
            assert handler.selected_purchase_snapshots(ids[5:6], include_building=True) == []

            def read(link):
                price, year = {url + '1234500': (302100, '2028'), url + '1234501': (331200, '2029')}[link]
                ad = Listing(link, 'immo_kurier', price_total=price, area_m2=47, bezirk='1200', processed_at=time.time(),
                             purchase_description='Fertigstellung ' + year, available_from=year)
                ad.validated_url = link
                return ad

            with patch('refresh_purchase_details.time.sleep'), patch('refresh_purchase_details.reader') as reader:
                reader.return_value.blocked = False
                reader.return_value.scrape_single_listing.side_effect = read
                stats = refresh(handler, ids[:1], include_building=True)
            assert stats['attempted'] == stats['updated'] == 2
            assert [r['available_from'] for r in rows.find({'available_from': {'$exists': True}}).sort('_id')] == ['2028', '2029']
            rows.insert_many([dict(base, bezirk=1200, url=url + str(2345600 + i), processed_at=now - 600) for i in range(65)])
            selected = handler.selected_purchase_snapshots(ids[:1], include_building=True)
            assert len(selected) == 60 and selected[0]['_id'] == ids[0]
            assert all(row['processed_at'] == now - 600 for row in selected[1:])
        finally:
            rows.drop()


@pytest.mark.parametrize('stated, expected', [
    ('Q4 2028', 'Q4 2028'), ('Q4/2028', 'Q4/2028'), ('4. Quartal 2028', '4. Quartal 2028'),
    ('Frühjahr 2028', 'Frühjahr 2028'), ('1. Juli 2028', '1. Juli 2028'), ('Ende Q4 2028', 'Ende Q4 2028'), ('Q3/Q4 2028', 'Q3/Q4 2028'), ('01.07.2028', '01.07.2028'), ('12/2028', '12/2028'),
])
def test_availability_text_keeps_the_year(stated, expected):
    from bs4 import BeautifulSoup
    from Application.scraping.immo_kurier_scraper import ImmoKurierScraper
    from Application.scraping.willhaben_scraper import WillhabenScraper
    soup = BeautifulSoup(f'<p>Verfügbar ab: {stated}</p><p>Zimmer 3</p>', 'html.parser')
    for scraper in (WillhabenScraper, ImmoKurierScraper):
        assert object.__new__(scraper).extract_available_from(soup) == expected


@pytest.mark.parametrize('metro_only', [True, False])
def test_station_centre_only_replaces_missing_subway_entrances(tmp_path, monkeypatch, metro_only):
    import importlib.util
    import json
    # The map libraries are not installed for tests. These fakes stand in for a small extract.
    osmium = MagicMock()
    for name, module in {'osmium': osmium, 'numpy': MagicMock(), 'shapely': MagicMock(),
                         'scipy': MagicMock(), 'scipy.spatial': MagicMock()}.items():
        monkeypatch.setitem(sys.modules, name, module)
    spec = importlib.util.spec_from_file_location('build_purchase_walks', ROOT / 'scripts/build_purchase_walks.py')
    walks = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(walks)

    entrances = [  # OSM node, station name, lines, street exit
        (1, 'Wien Zieglergasse', ['U3'], 'Webgasse'), (2, 'Wien Zieglergasse', ['U3'], 'Andreasgasse'),
        (3, 'Wien Spittelau', ['U4', 'U6'], None), (4, 'Wien Meidling', ['U6'], None),
        (5, 'Volkstheater', ['U3'], None), (6, 'Wien Frankhplatz', ['U5'], None),
    ]
    relations, nodes = [], []
    for ref, station, lines, street in entrances:
        stop = MagicMock(type='n', ref=ref + 100, role='stop')
        relations += [MagicMock(tags={'route': 'subway', 'ref': line}, members=[stop]) for line in lines]
        relations.append(MagicMock(tags={'public_transport': 'stop_area', 'name': station},
                                   members=[stop, MagicMock(type='n', ref=ref, role='')]))
        tags = {'railway': 'subway_entrance', **({'name': street} if street else {})}
        nodes.append(MagicMock(id=ref, tags=tags, location=MagicMock(lat=48.2, lon=16.35)))
    osmium.FileProcessor.side_effect = lambda path, *kind: (
        relations if kind else MagicMock(with_locations=lambda: nodes))

    metro = [[48.19, 16.34, 'Zieglergasse', 'U3'], [48.19, 16.35, 'Zieglergasse', 'U3'],
             [48.23, 16.35, 'Spittelau', 'U4, U6'], [48.18, 16.33, 'Meidling Hauptstraße', 'U4'],
             [48.20, 16.35, 'Wien Volkstheater', 'U3'],
             [48.25, 16.39, 'Floridsdorf', 'U6'], [48.27, 16.41, 'Floridsdorf', 'U6']]
    (tmp_path / 'vienna-transit.json').write_text(json.dumps({'metro': metro, 'bus': [], 'tram': []}))
    monkeypatch.setattr(walks, 'DATA', tmp_path)
    monkeypatch.setattr(walks, 'cache', tmp_path, raising=False)
    monkeypatch.setattr(walks, 'features', lambda name: [])

    *_, sites = walks.network(metro_only=metro_only)

    assert set(sites['metro']) == {
        (1, 'U3 Wien Zieglergasse · Webgasse'), (2, 'U3 Wien Zieglergasse · Andreasgasse'),
        (3, 'U4 Wien Spittelau / U6 Wien Spittelau'), (4, 'U6 Wien Meidling'), (5, 'U3 Volkstheater'),
        ('Meidling Hauptstraße', 'U4 Meidling Hauptstraße · station centre'),
        ('Floridsdorf', 'U6 Floridsdorf · station centre'),
    }
    [centre] = sites['metro']['Floridsdorf', 'U6 Floridsdorf · station centre']
    assert [round(value) for value in centre] == [round(value) for value in walks.xy(48.26, 16.40)]
