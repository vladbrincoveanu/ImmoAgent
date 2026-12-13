"""Recheck existing Willhaben transfers without replaying new-listing notifications."""
import argparse
from collections import Counter
import os
import re
import time
from urllib.parse import parse_qs, urlsplit

from bs4 import BeautifulSoup
import requests

from Application.helpers.listing_validator import validated_detail_url
from Application.scraping.willhaben_scraper import WillhabenScraper
from Integration.mongodb_handler import MongoDBHandler

DETAIL = re.compile(
    r'https://www\.willhaben\.at/iad/immobilien/d/mietwohnungen/wien/'
    r'[\w-]+/[\w-]+-([0-9]+)/?'
)


def inspect_transfer(session, url):
    """Return a publisher status and advertised monthly rent for this exact ad."""
    match = DETAIL.fullmatch(url or '')
    if not match:
        return 'unsupported', None
    response = session.get(url, allow_redirects=False, timeout=15)
    if response.status_code in (403, 429):
        return 'blocked', None
    # Preserve the normal removal check, using the original detail URL only.
    # A 404 after following a redirect would tell us nothing about this ad.
    if response.status_code in (404, 410):
        return 'expired', None
    if response.status_code in (301, 302, 307, 308):
        target = urlsplit(response.headers.get('Location', ''))
        if (target.scheme == 'https' and target.hostname == 'www.willhaben.at'
                and (target.path.startswith('/iad/immobilien/mietwohnungen/')
                     or target.path == '/iad/kaufen-und-verkaufen/')
                and parse_qs(target.query).get('fromExpiredAdId') == [match[1]]):
            return 'expired', None
        return 'redirect', None
    if response.status_code != 200:
        return 'unavailable', None
    soup = BeautifulSoup(response.content, 'html.parser')
    advert = WillhabenScraper._get_advert_details(soup)
    if not isinstance(advert, dict) or str(advert.get('id')) != match[1]:
        return 'unrecognized', None
    status = (advert.get('advertStatus') or {}).get('id')
    if status not in ('active', 'reserved', 'sold'):
        return 'unrecognized', None
    if status == 'active' and (advert.get('disposed') or not validated_detail_url(
            url, soup, final_url=response.url)):
        return 'unrecognized', None
    return status, WillhabenScraper.extract_monthly_rent(soup, advert)


def refresh(handler, session, *, apply=False, update_availability=False):
    snapshots = handler.transfer_snapshots()
    stats = Counter(candidates=len(snapshots), checked=0, failed=0)
    consecutive_failures = 0
    for row in snapshots:
        if stats['checked']:
            time.sleep(1)
        try:
            status, rent = inspect_transfer(session, row['url'])
        except (requests.RequestException, ValueError, AttributeError, TypeError):
            status, rent = 'unavailable', None
        stats['checked'] += 1
        stats[status] += 1
        if status not in ('active', 'reserved', 'sold', 'expired'):
            stats['failed'] += 1
            consecutive_failures += 1
            if status == 'blocked' or consecutive_failures >= 5:
                stats['stopped'] = True
                break
            continue
        consecutive_failures = 0
        if rent is not None:
            stats[f'{status}_with_rent'] += 1
        if apply:
            updated = handler.record_transfer_check(row, status, rent, update_availability=update_availability)
            stats['updated' if updated else 'changed_since_read'] += 1
    # Do not replay an observation over a concurrent update. The next pass
    # reads both the saved record and the publisher's page again.
    if conflicts := stats['changed_since_read']:
        print(f"::warning::{conflicts} transfer {'update' if conflicts == 1 else 'updates'} skipped "
              "because the saved data changed. Eligible ads will be checked again next run.", flush=True)
    return dict(stats)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--apply', action='store_true', help='Save confirmed results (default is a dry run)')
    parser.add_argument('--update-availability', action='store_true', help='Also archive closed ads and pause reservations')
    args = parser.parse_args()
    if not os.getenv('MONGODB_URI'):
        parser.error('MONGODB_URI is required')
    db = MongoDBHandler(uri=os.environ['MONGODB_URI'], maintain_indexes=False)
    try:
        if db.collection is None:
            raise SystemExit('Database unavailable')
        with requests.Session() as session:
            results = refresh(db, session, apply=args.apply, update_availability=args.update_availability)
        print('Transfer rent check', 'applied' if args.apply else 'preview', results, flush=True)
        # A small queue can tolerate one miss if another ad was confirmed.
        # Never report success after a block, a stopped pass or a total outage.
        failed, checked = results['failed'], results['checked']
        if failed:
            message = f'{failed} of {checked} source checks failed. Unconfirmed records were left unchanged.'
            if results.get('stopped') or failed == checked or failed > max(1, checked // 10):
                raise SystemExit(message)
            print(f'::warning::{message}', flush=True)
    finally:
        db.close()
