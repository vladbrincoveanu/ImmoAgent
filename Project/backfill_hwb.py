"""Recheck legacy Vienna purchase ads for an explicit heating-demand class."""
import argparse
from collections import Counter
import os
import time
from urllib.parse import urljoin

from bson import ObjectId
from bs4 import BeautifulSoup
import requests

from Application.helpers.listing_validator import validated_detail_url
from Application.scraping.energy_certificate import PURCHASE_DETAIL, advertised_energy
from Application.scraping.willhaben_scraper import WillhabenScraper
from Integration.mongodb_handler import MongoDBHandler


# Same conservative upper limits as dashboard/lib/energy-grade.ts. Never
# generate a letter from a number, including when a certificate omits it.
MAX_HWB = {'A++': 10, 'A+': 15, 'A': 40, 'B': 60, 'C': 100, 'D': 150, 'E': 200, 'F': 250, 'G': 1000}


def detail_url(source, url):
    if not isinstance(url, str):
        return None
    match = PURCHASE_DETAIL[source].fullmatch(url)
    if not match:
        return None
    if source == 'immo_kurier':
        # The old long Dibeo paths redirect to the numeric expose path.
        return 'https://www.dibeo.at/expose/' + match[1]
    return url


def inspect_ad(session, source, url):
    """Fetch only known detail endpoints. Never follow a redirect to another ad."""
    url = detail_url(source, url)
    if not url:
        return 'unsupported', None
    expected = PURCHASE_DETAIL[source].fullmatch(url)[1]
    for hop in range(2):
        response = session.get(url, allow_redirects=False, timeout=15)
        if response.status_code in (202, 403, 429):
            return 'blocked', None
        if response.status_code == 200:
            break
        if hop or response.status_code not in (301, 302, 307, 308):
            return 'retry', None
        target = detail_url(source, urljoin(url, response.headers.get('Location', '')))
        if not target or target == url or PURCHASE_DETAIL[source].fullmatch(target)[1] != expected:
            return 'retry', None
        url = target

    soup = BeautifulSoup(response.content, 'html.parser')
    if not validated_detail_url(url, soup, final_url=response.url):
        return 'retry', None
    advert = None
    if source == 'willhaben':
        advert = WillhabenScraper._get_advert_details(soup)
        if (str(advert.get('id')) != expected or advert.get('disposed')
                or (advert.get('advertStatus') or {}).get('id') != 'active'):
            return 'retry', None
    else:
        canonical = soup.select_one('link[rel="canonical"][href]')
        href = canonical['href'].strip() if canonical else ''
        canonical_url = href and detail_url(source, urljoin(url, href))
        if not canonical_url or canonical_url.rstrip('/') != url.rstrip('/'):
            return 'retry', None
    cert = advertised_energy(soup, advert)
    if not cert.energy_class or (cert.hwb_value and cert.hwb_value > MAX_HWB[cert.energy_class]):
        return 'ungraded', None
    return 'verified', cert


def refresh(handler, session, source, *, apply=False, limit=100, ids=None):
    rows = handler.legacy_hwb_snapshots(source, limit, ids)
    stats = Counter(candidates=len(rows), checked=0)
    failures = 0
    for row in rows:
        if stats['checked']:
            time.sleep(2)
        try:
            status, cert = inspect_ad(session, source, row['url'])
        except (requests.RequestException, ValueError, TypeError, AttributeError):
            status, cert = 'retry', None
        stats['checked'] += 1
        stats[status] += 1
        if status == 'blocked':
            break
        if apply and status != 'unsupported':
            updated = handler.record_hwb_check(source, row, status, cert)
            stats['updated' if updated else 'changed'] += 1
        failures = failures + 1 if status == 'retry' else 0
        if failures >= 5:
            break
    return stats


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--apply', action='store_true', help='Save HWB checks (default is a dry run)')
    parser.add_argument('--source', choices=PURCHASE_DETAIL)
    parser.add_argument('--limit', type=int, default=100, help='Maximum ads per publisher')
    parser.add_argument('--listing-id', action='append', help='Restrict to a listing (repeatable)')
    args = parser.parse_args()
    if not 1 <= args.limit <= 500:
        parser.error('limit must be between 1 and 500')
    if args.listing_id:
        if not all(ObjectId.is_valid(value) for value in args.listing_id):
            parser.error('each listing ID must be a 24-character hexadecimal ObjectId')
        args.listing_id = [ObjectId(value) for value in args.listing_id]
    if not os.environ.get('MONGODB_URI'):
        parser.error('MONGODB_URI is required')
    db = MongoDBHandler(uri=os.environ['MONGODB_URI'], maintain_indexes=False)
    try:
        if db.collection is None:
            raise SystemExit('Database unavailable')
        for source in [args.source] if args.source else PURCHASE_DETAIL:
            with requests.Session() as session:
                stats = refresh(db, session, source, apply=args.apply, limit=args.limit, ids=args.listing_id)
            print(source, 'applied' if args.apply else 'preview', dict(stats), flush=True)
            if stats['blocked'] or stats['retry'] or stats['changed']:
                print(f'::warning::{source} has incomplete checks. Outstanding ads remain eligible for retry.')
    finally:
        db.close()
