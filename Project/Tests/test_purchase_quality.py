import os
import runpy
import sys
import time
from datetime import datetime, timedelta, timezone
from pathlib import Path
from unittest.mock import MagicMock, patch

import pytest
import requests
from bs4 import BeautifulSoup

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / 'Project'))

from Application import main
from Application.cleanup import mark_taken_listings
from Application.scraping.purchase_quality import ad_text, auction_ad, distinct_purchases, removed_redirect, set_advertised_walk
from Domain.listing import Listing
from Domain.sources import Source
from Integration.mongodb_handler import MongoDBHandler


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


def test_walk_ignores_related_ads():
    soup = BeautifulSoup('<div itemprop="description">U2 in 8 Gehminuten</div>'
                         '<aside>U1 in 2 Gehminuten</aside>', 'html.parser')
    ad = Listing('https://example.org/a', Source.IMMO_KURIER)
    set_advertised_walk(ad, ad_text(soup, ad.title))
    assert ad.ubahn_walk_minutes == 8


def test_top_picks_filter_auctions_and_keep_separate_units():
    flat = dict(title="Apartment", area_m2=75, rooms=3, bezirk="1100", address="Weg 1",
                unit_number="7", price_total=250000, ubahn_walk_minutes=4)
    rows = [dict(flat, processed_at=1), dict(flat, processed_at=2, price_total=245000),
            dict(flat, unit_number="8"), dict(flat, title="Versteigerung"), dict(flat, is_genossenschaft=True)]
    picks = list(distinct_purchases(rows))
    assert [row["price_total"] for row in picks] == [245000, 250000]
    assert all(row["ubahn_walk_minutes"] is None for row in picks)


def test_ordinary_auction_title_and_removed_dibeo_redirect():
    assert auction_ad('https://www.dibeo.at/expose/123zwangsversteigerung/123', 'Altbau')
    assert auction_ad('https://www.dibeo.at/expose/asyndrom/123', 'Altbau')
    assert auction_ad('https://example.org', 'BIETERVERFAHREN! Altbau')
    assert not auction_ad('https://www.dibeo.at/expose/123', 'Altbau')
    assert not removed_redirect('https://example.org/?entityRemoved=1')
    mongo = MagicMock()
    mongo.collection.find.return_value = [{'url': 'https://www.dibeo.at/expose/123'}]
    with patch('Application.cleanup.requests.head', side_effect=[
        requests.Timeout(), MagicMock(status_code=503),
        MagicMock(status_code=200, url='https://www.dibeo.at/a/seller/a?entityRemoved=1'),
    ]):
        for expected in [0, 0, 1]:
            assert mark_taken_listings(mongo)['newly_taken'] == expected
    mongo.mark_listing_taken.assert_called_once_with('https://www.dibeo.at/expose/123')


def test_missed_schedule_guard():
    guard = runpy.run_path(str(ROOT / '.github/scripts/refresh-guard.py'))
    now = datetime.now(timezone.utc)
    def run(hours, status='completed', conclusion='success'):
        return {'conclusion': conclusion, 'status': status, 'createdAt': (now - timedelta(hours=hours)).isoformat()}

    assert guard['overdue']([], 12, now)
    assert guard['overdue']([run(13)], 12, now)
    assert not guard['overdue']([run(11)], 12, now)
    assert not guard['overdue']([run(27, 'in_progress')], 26, now)
    assert guard['overdue']([run(3, conclusion='failure'), run(13)], 12, now)
    assert not guard['overdue']([run(3, conclusion='failure'), run(6)], 12, now)
    assert not guard['overdue']([run(1, conclusion='failure')], 12, now)
    with patch('subprocess.check_output', return_value=b'[]'), patch('subprocess.run') as dispatch:
        guard['check']('example/repo', 'main', dry_run=True)
        dispatch.assert_not_called()
        guard['check']('example/repo', 'main')
        assert dispatch.call_count == 2
        assert 'recovery=true' in dispatch.call_args_list[0].args[0]
        assert 'daily-revalidation.yml' in dispatch.call_args_list[1].args[0]


def test_scheduled_refresh_does_not_report_success_when_offline(monkeypatch):
    monkeypatch.setattr(sys, 'argv', ['run.py', '--require-fresh-purchases'])
    with patch.object(main, 'load_config', return_value={'mongodb_uri': 'mongodb://fake/'}), \
         patch.object(main, 'test_system_components', return_value={'mongodb': False}):
        with pytest.raises(RuntimeError, match='MongoDB'):
            main.main()


def test_recovery_skips_integrations_and_fails_if_inventory_still_stale(monkeypatch):
    monkeypatch.setattr(sys, 'argv', ['run.py', '--purchase-refresh', '--skip-images'])
    fake = MagicMock()
    fake.has_purchase_observation.return_value = False
    with patch.object(main, 'load_config', return_value={'mongodb_uri': 'mongodb://fake/'}), \
         patch.object(main, 'MongoDBHandler', return_value=fake), \
         patch.object(main, 'test_system_components') as probe, \
         patch.object(main, 'deep_cleanup_database') as cleanup, \
         patch.object(main, 'scrape_willhaben', return_value=([], 'willhaben')), \
         patch.object(main, 'scrape_immo_kurier', return_value=([], 'immo_kurier')), \
         patch.object(main, 'scrape_derstandard', return_value=([], 'derstandard')), \
         patch.object(main, 'scrape_genossenschaft') as coops, \
         patch.object(main, 'revalidate_scraped_source') as sweep:
        with pytest.raises(RuntimeError, match='No current purchase'):
            main.main()
        for unused in [probe, cleanup, coops, sweep]:
            unused.assert_not_called()


@pytest.mark.integration
def test_same_url_refresh_restores_current_price_and_preserves_history():
    uri = os.getenv('MONGODB_URI', '')
    if not uri.startswith(('mongodb://localhost:', 'mongodb://127.0.0.1:')):
        pytest.skip('Requires local MongoDB')
    from pymongo import MongoClient
    from uuid import uuid4
    url = 'https://fixture.invalid/' + uuid4().hex
    ad = Listing(url, Source.IMMO_KURIER, title='U-Bahn in 3 Gehminuten', bezirk='1100',
                 price_total=259000, area_m2=85, rooms=3, processed_at=time.time())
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
            with patch('Integration.mongodb_handler.MongoDBHandler'), patch.object(main, 'validate_url', return_value=True):
                main.save_listings_to_mongodb([ad], uri, 'immo_ci', 'quality')
            stored = listings.find_one({'url': url})
            assert stored['price_total'] == 259000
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
            with patch('Integration.mongodb_handler.MongoDBHandler'), patch.object(main, 'validate_url') as validate:
                main.save_listings_to_mongodb([ad], uri, 'immo_ci', 'quality')
                validate.assert_not_called()
            assert not handler.recently_scraped(url)
            assert listings.find_one({'url': url})['listing_status'] == 'taken'
        finally:
            listings.delete_one({'url': url})
