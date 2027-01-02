"""Network-free regressions for the VPS feed workers."""
from pathlib import Path
import sys
from unittest.mock import Mock, call

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import coop_worker as worker
from Domain.listing import Listing
from Domain.sources import Source


def builder(price=900):
    return Listing(url='https://mygewo.at/angebot/1', source=Source.GENOSSENSCHAFT,
                   is_genossenschaft=True, coop_kind='mygewo', buyable=False,
                   price_total=price, area_m2=70, rooms=3, bezirk='1100')


@pytest.mark.parametrize('failed_page', [0, 1])
def test_incomplete_crawls_deliver_but_never_signal_success(monkeypatch, failed_page):
    source = worker.poll.coop
    monkeypatch.setattr(source, 'fetch', lambda url: '<html/>')
    monkeypatch.setattr(source, '_units_to_listings', lambda *_: [builder()])
    monkeypatch.setattr(source.requests, 'get', Mock(return_value=Mock(text='{}')))
    pages = [{'units': [{'uuid': 'a'}], 'total': 2, 'hasNextPage': True}] * failed_page + [None]
    monkeypatch.setattr(source, '_find_units_payload', Mock(side_effect=pages))
    process = Mock(return_value={builder().url})
    monkeypatch.setattr(worker.poll, 'process_offers', process)
    with pytest.raises(RuntimeError, match='Incomplete'):
        worker.Feed(Mock()).mygewo()
    process.assert_called_once()


def test_direct_offers_refresh_changes_and_retry_unsaved_rows(monkeypatch):
    process = Mock(side_effect=lambda db, rows, wh: {item.url for item in rows})
    monkeypatch.setattr(worker.poll, 'process_offers', process)
    retry = Mock()
    monkeypatch.setattr(worker.poll, 'deliver_user_alerts', retry)
    inventory = Mock(side_effect=[[builder()], [builder()], [builder(910)], [builder(910)], [builder(910)]])
    monkeypatch.setattr(worker.poll.coop, 'crawl_mygewo', lambda states: (inventory(), True))
    feed = worker.Feed(Mock())
    assert feed.mygewo() == 1
    assert feed.mygewo() == 0
    retry.assert_called_once_with(feed.db, [])
    process.side_effect = lambda *args: set()
    assert feed.mygewo() == 1
    assert feed.mygewo() == 1
    assert feed.mygewo() == 1


def test_aliases_stay_together_even_when_only_one_is_already_stored(monkeypatch):
    a, b = builder(), builder()
    b.url += '2'
    a.builder_url = b.builder_url = 'https://gesiba.at/wohnung-010001418110016'
    b.address = 'Beispielweg 5, 1100 Wien'
    db = Mock()
    db.get_listings_by_urls.return_value = {a.url: {}}
    db.refresh_coop_listings.return_value = set()
    db.upsert_coop_listing.return_value = 'updated'
    db.get_alert_subscriptions.return_value = []
    monkeypatch.setattr(worker.poll.coop, 'crawl_mygewo', lambda states: ([a, b], True))
    monkeypatch.setattr(worker.poll.coop, 'resolve_offer_details', lambda url: {'image_url': ''})
    monkeypatch.setattr(worker.poll.coop, 'resolve_builder_image', lambda url: '')
    deliver = Mock()
    monkeypatch.setattr(worker.poll, 'deliver_user_alerts', deliver)
    feed = worker.Feed(db)
    assert feed.mygewo() == 1
    assert deliver.call_args.args[1] == []
    assert db.upsert_coop_listing.call_args.args[0]['url'] == b.url


def test_initial_refreshes_are_spread_and_new_units_go_first(monkeypatch):
    now = [0]
    monkeypatch.setattr(worker.time, 'monotonic', lambda: now[0])
    rows = [builder() for _ in range(50)]
    for i, row in enumerate(rows):
        row.url += str(i)
    monkeypatch.setattr(worker.poll.coop, 'crawl_mygewo', lambda states: (rows, True))
    process = Mock(side_effect=lambda db, group, wh: {item.url for item in group})
    monkeypatch.setattr(worker.poll, 'process_offers', process)
    feed = worker.Feed(Mock())
    assert feed.mygewo() == 50
    rows.append(builder())
    now[0] = 30
    assert feed.mygewo() == 6
    assert process.call_args_list[-2].args[1] == [rows[-1]]
    assert len(process.call_args.args[1]) == 5


def test_cache_expires_and_disappearance_resets_it(monkeypatch):
    monkeypatch.setattr(worker.poll, 'process_offers', lambda db, rows, wh: {item.url for item in rows})
    other = builder()
    other.url += '2'
    inventory = Mock(side_effect=[[builder()], [builder()], [other], [builder()]])
    monkeypatch.setattr(worker.poll.coop, 'crawl_mygewo', lambda states: (inventory(), True))
    now = [0]
    monkeypatch.setattr(worker.time, 'monotonic', lambda: now[0])
    feed = worker.Feed(Mock())
    assert feed.mygewo() == 1
    now[0] = 1000
    assert feed.mygewo() == 1
    assert feed.mygewo() == 1
    assert feed.mygewo() == 1


def test_willhaben_streams_details_without_builder_crawl(monkeypatch):
    events = []
    scraper = Mock(source_available=True)
    scraper._fetch_with_retry.return_value.text = '<html/>'
    scraper.extract_listing_urls.return_value = ['a', 'b']

    def detail(url):
        events.append(('fetch', url))
        return Listing(url=url, source=Source.WILLHABEN)

    def deliver(db, rows, new):
        assert rows == new
        events.append(('deliver', rows[0].url))
        # Only the first was saved. The second must be retried on the next pass.
        return {'a'} if rows[0].url == 'a' else set()

    scraper.scrape_single_listing.side_effect = detail
    monkeypatch.setattr(worker.poll.coop, 'crawl_mygewo', Mock(side_effect=AssertionError))
    monkeypatch.setattr(worker.poll, 'willhaben_source', lambda *_: (scraper, lambda url: True))
    monkeypatch.setattr(worker.poll, 'process_offers', deliver)
    feed = worker.Feed(Mock())
    assert feed.willhaben() == 2
    assert events == [('fetch', 'a'), ('deliver', 'a'), ('fetch', 'b'), ('deliver', 'b')]
    assert feed.willhaben() == 1
    assert events[4:] == [('deliver', 'b')]
    assert scraper.session.close.call_count == 2
    scraper._fetch_with_retry.return_value = None
    with pytest.raises(RuntimeError, match='response'):
        feed.willhaben()
    assert scraper.session.close.call_count == 3


def test_an_unsaved_rental_remains_eligible_for_alerts(monkeypatch):
    monkeypatch.delenv('TELEGRAM_MAIN_BOT_TOKEN', raising=False)
    monkeypatch.delenv('COOP_CHANNEL_ALERT_OWNERS', raising=False)
    listing = Listing(url='https://example.invalid/rental', source=Source.WILLHABEN,
                      area_m2=60, price_total=900)
    db = Mock()
    db.get_alert_subscriptions.return_value = []
    db.get_active_alerts.return_value = []
    db.upsert_coop_listing.return_value = 'invalid'
    assert worker.poll.process_offers(db, [listing], [listing]) == set()
    db.upsert_coop_listing.return_value = 'error'
    assert worker.poll.process_offers(db, [listing], [listing]) == set()

    def fail(db, rows, validation_failures):
        validation_failures.add(listing.url)

    monkeypatch.setattr(worker.poll, 'deliver_user_alerts', fail)
    db.upsert_coop_listing.reset_mock()
    assert worker.poll.process_offers(db, [listing], [listing]) == set()
    db.upsert_coop_listing.assert_not_called()


def test_start_to_start_cadence_backoff_and_no_catchup(monkeypatch):
    stop = Mock()
    stop.is_set.side_effect = [False] * 5 + [True]
    now = [0]

    def poll():
        now[0] += 7 if now[0] == 0 else 35
        if now[0] in (42, 77):
            raise TimeoutError
        return 2

    monkeypatch.setattr(worker.time, 'monotonic', lambda: now[0])
    worker.serve('test', poll, stop, 30)
    assert stop.wait.call_args_list == [call(23), call(60), call(120), call(1), call(1)]


def test_readiness_waits_for_first_success_after_feed_outage(monkeypatch):
    stop = Mock()
    stop.is_set.side_effect = [False, False, False, True]
    ready = Mock()
    monkeypatch.setattr(worker, 'notify_ready', ready)
    poll = Mock(side_effect=[TimeoutError(), 0, 1])
    observed = []
    stop.wait.side_effect = lambda seconds: observed.append(ready.call_count)
    worker.serve('test', poll, stop, 30)
    assert observed == [0, 1, 1]


def test_k3s_readiness_requires_a_complete_poll_even_after_restart(tmp_path, monkeypatch):
    monkeypatch.setenv('COOP_HEALTH_DIR', str(tmp_path))
    ready, progress = tmp_path / 'ready', tmp_path / 'progress'
    ready.touch()
    stop = Mock()
    stop.is_set.side_effect = [False, False, True]
    observed = []
    stop.wait.side_effect = lambda _: observed.append((progress.exists(), ready.exists()))
    worker.serve('mygewo', Mock(side_effect=[TimeoutError(), 1]), stop, 30)
    assert observed == [(True, False), (True, True)]
