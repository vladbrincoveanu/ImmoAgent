"""One long-running co-op feed per service. The Actions entry point stays one-shot."""
import argparse
import logging
import os
import signal
import socket
import time
from dataclasses import replace
from pathlib import Path
from threading import Event

import run_coop as poll
from Application.coop_units import provider_key

log = logging.getLogger("coop_worker")
REFRESH_SECONDS = 300


class Feed:
    """Short-lived hints only. Mongo owns delivery claims and retries across restarts."""

    def __init__(self, db):
        self.db = db
        self.builders = {}
        self.inspected = {}
        self.references = ()
        self.refresh_references = 0

    def mygewo(self):
        seen, complete = poll.coop.crawl_mygewo(poll.coop.SOURCES['MYGEWO']['states'])
        if not seen:
            raise RuntimeError("No builder inventory returned")
        poll.prepare_contributions(seen)
        # Keep aliases together. Even a less complete URL already in Mongo
        # means the preferred representative is not a new offer.
        groups = {}
        for listing in seen:
            key = provider_key(listing.builder_url, listing.url) or listing.url
            groups.setdefault(key, []).append(listing)
        now = time.monotonic()
        current = {}
        changed = []
        refresh = []
        snapshots = {}
        for index, group in enumerate(groups.values()):
            url = poll.preferred_units(group)[0].url
            # process_offers enriches the original with photos and builder URLs.
            snapshot = [replace(item, processed_at=None) for item in group]
            prior = self.builders.get(url)
            if prior and prior[1] == snapshot:
                if now < prior[0]:
                    current[url] = prior
                    continue
                refresh.extend(group)
            else:
                changed.extend(group)
            # Spread initial expirations over ten ticks. Otherwise the entire
            # inventory would age out and block discovery in the same pass.
            ttl = REFRESH_SECONDS if prior else REFRESH_SECONDS * (10 - index % 10) / 10
            snapshots[url] = (ttl, snapshot)

        if not snapshots:
            poll.deliver_user_alerts(self.db, [])
        # Send for new units before any routine refresh work.
        for rows in (changed, refresh):
            if rows:
                for url in poll.process_offers(self.db, rows, []):
                    ttl, snapshot = snapshots[url]
                    current[url] = (time.monotonic() + ttl, snapshot)
        if not complete:
            raise RuntimeError("Incomplete mygewo inventory")
        self.builders = current
        return len(snapshots)

    def willhaben(self):
        now = time.monotonic()
        self.inspected = {url: entry for url, entry in self.inspected.items() if entry[0] > now}
        if now >= self.refresh_references:
            self.references = self.db.contribution_references()
            self.refresh_references = now + REFRESH_SECONDS
        scraper, is_new = poll.willhaben_source(self.db, self.references)
        retry = []

        def needs_detail(url):
            if url not in self.inspected:
                return is_new(url)
            # Ordinary rentals can match an alert even when the inventory
            # price floor rejects them. Recheck matches without refetching.
            _, unsaved = self.inspected[url]
            if unsaved is not None and is_new(url):
                retry.append(unsaved)
            return False

        def deliver(listing):
            # Do not make a new transfer wait for the other nine detail pages.
            done = poll.process_offers(self.db, [listing], [listing])
            saved = listing.url in done
            if saved or not poll.is_coop_listing(listing):
                self.inspected[listing.url] = (time.monotonic() + REFRESH_SECONDS, None if saved else listing)

        try:
            rows = poll.crawl_newest(
                scraper, is_new=needs_detail,
                keep=lambda listing: True, on_listing=deliver, require_feed=True)
            if retry:
                poll.process_offers(self.db, retry, retry)
            if getattr(scraper, "source_available", True) is False:
                raise RuntimeError("Willhaben requested a pause")
            if not rows and not retry:
                poll.deliver_user_alerts(self.db, [])
            return len(rows) + len(retry)
        finally:
            scraper.session.close()

    def sweep(self):
        # The broader, slower transfer search has its own timer. It uses the
        # same Mongo request schedule and delivery ledgers as the newest feed.
        scraper, is_new = poll.willhaben_source(self.db, self.db.contribution_references())
        try:
            rows = poll.missed_transfers(scraper, [], is_new)
            poll.process_offers(self.db, rows, rows)
            return len(rows)
        finally:
            scraper.session.close()


def notify_ready():
    """Unblock systemd startup only after a complete poll."""
    address = os.environ.get('NOTIFY_SOCKET')
    if not address:
        return
    if address.startswith('@'):
        address = '\0' + address[1:]
    with socket.socket(socket.AF_UNIX, socket.SOCK_DGRAM) as sock:
        sock.sendto(b'READY=1', address)


def serve(name, poll_once, stop, interval):
    """Start-to-start interval, no parallel runs or catch-up bursts."""
    failures = 0
    last_success = None
    health = os.environ.get('COOP_HEALTH_DIR')
    if health:
        # A pod's emptyDir survives container restarts.
        ready = Path(health, 'ready')
        ready.unlink(missing_ok=True)
        progress = Path(health, 'progress')
        progress.touch()
    while not stop.is_set():
        started = time.monotonic()
        try:
            count = poll_once()
        except Exception:
            failures += 1
            delay = min(900, interval * 2 ** min(failures, 6))
            log.exception("%s poll failed, backing off for %ds", name, delay)
        else:
            failures = 0
            if health:
                ready.touch()
            if last_success is None:
                notify_ready()
            elapsed = time.monotonic() - started
            gap = 'first' if last_success is None else f'{started - last_success:.1f}s'
            log.info("%s poll completed in %.1fs, gap between successful poll starts %s, "
                     "%d offers processed", name, elapsed, gap, count)
            last_success = started
            # A poll that ran long gets a brief pause. Never enqueue old ticks.
            delay = max(1, interval - elapsed)
        if health:
            # Backing off after a publisher error is still a responsive loop.
            progress.touch()
        stop.wait(delay)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("feed", choices=("mygewo", "willhaben", "sweep"))
    parser.add_argument("--interval", type=int, default=30)
    args = parser.parse_args()
    if args.interval < 30:
        parser.error("Use an interval of at least 30 seconds")
    uri = os.environ.get("MONGODB_URI")
    if not uri:
        parser.error("MONGODB_URI is required")
    poll.load_address_index()
    db = poll.MongoDBHandler(uri=uri)
    if db.collection is None:
        raise SystemExit("MongoDB unavailable")
    try:
        feed = Feed(db)
        if args.feed == "sweep":
            feed.sweep()
            return
        stop = Event()
        for sig in (signal.SIGTERM, signal.SIGINT):
            signal.signal(sig, lambda *_: stop.set())
        serve(args.feed, getattr(feed, args.feed), stop, args.interval)
    finally:
        db.close()


if __name__ == "__main__":
    main()
