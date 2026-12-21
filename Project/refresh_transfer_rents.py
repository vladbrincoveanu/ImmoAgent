"""Recheck existing Willhaben transfers without replaying new-listing notifications."""
import argparse
from collections import Counter
import os
import re
import time
from urllib.parse import parse_qs, urljoin, urlsplit

from bs4 import BeautifulSoup
import requests

from Application.helpers.listing_validator import validated_detail_url
from Application.scraping.field_extractors import extract_is_private_coop_transfer
from Domain.listing import ComparableContribution, ContributionEstimate, OriginalContribution
from Application.scraping.willhaben_private_coop import TRANSFER_DETAIL
from Application.scraping.willhaben_rate import paced_session, WillhabenPaused
from Application.scraping.willhaben_scraper import WillhabenScraper
from Integration.mongodb_handler import MongoDBHandler

DETAIL = re.compile(TRANSFER_DETAIL)


def inspect_transfer(session, url, *, retry_after=None, references=(), costs=None):
    """Return status, monthly rent and upfront contribution for this exact ad."""
    match = DETAIL.fullmatch(url or '')
    if not match:
        return 'unsupported', None, None
    for hop in range(2):
        response = session.get(url, allow_redirects=False, timeout=15)
        if response.status_code == 429 and retry_after and retry_after(response.headers.get('Retry-After')):
            response = session.get(url, allow_redirects=False, timeout=15)
        if response.status_code in (403, 429):
            return 'blocked', None, None
        if response.status_code in (404, 410):
            # A broken redirect target is not evidence that the original ad expired.
            return ('redirect' if hop else 'expired'), None, None
        if response.status_code not in (301, 302, 303, 307, 308):
            break
        target = urlsplit(urljoin(url, response.headers.get('Location', '')))
        if target.scheme != 'https' or target.netloc not in ('www.willhaben.at', 'willhaben.at'):
            return 'redirect', None, None
        expired = parse_qs(target.query, keep_blank_values=True).get('fromExpiredAdId')
        if expired is not None:
            if target.path.startswith('/iad/') and expired == [match[1]]:
                return 'expired', None, None
            return 'redirect', None, None
        # Follow a changed slug once, only for this exact Vienna rental.
        canonical = target._replace(query='', fragment='').geturl()
        other = DETAIL.fullmatch(canonical)
        if hop or canonical == url or not other or other[1] != match[1]:
            return 'redirect', None, None
        url = canonical
    if response.status_code != 200:
        return 'unavailable', None, None
    soup = BeautifulSoup(response.content, 'html.parser')
    advert = WillhabenScraper.get_advert_details(soup)
    if not isinstance(advert, dict) or str(advert.get('id')) != match[1]:
        return 'unrecognized', None, None
    status = (advert.get('advertStatus') or {}).get('id')
    if status not in ('active', 'reserved', 'sold'):
        return 'unrecognized', None, None
    if status == 'active' and (advert.get('disposed') or not validated_detail_url(
            url, soup, final_url=response.url)):
        return 'unrecognized', None, None
    if status == 'active' and not extract_is_private_coop_transfer(soup.get_text().lower()):
        # Re-evaluate old matches without expiring an otherwise live rental.
        return 'not_transfer', None, None
    rent = WillhabenScraper.extract_monthly_rent(soup, advert)
    if costs is not None:
        costs['abloese'] = WillhabenScraper.extract_abloese(advert)
    return status, rent, WillhabenScraper.extract_transfer_contribution(
        advert, soup=soup, rent=rent if status == 'active' else None, references=references)


def refresh(handler, session, *, apply=False):
    snapshots = handler.transfer_snapshots()
    references = handler.contribution_references() if snapshots else ()
    stats = Counter(candidates=len(snapshots), checked=0, failed=0)

    def retry_after(seconds):
        # One short, publisher-authorized pause per batch. Do not retry a
        # denial or guess a shorter wait when the server asks for more time.
        if stats['rate_limit_retries'] or not re.fullmatch(r'[0-9]{1,2}', seconds or ''):
            return False
        delay = int(seconds)
        if delay > 60:
            return False
        stats['rate_limit_retries'] += 1
        time.sleep(max(1, delay))
        return True

    consecutive_failures = 0
    for row in snapshots:
        if stats['checked']:
            time.sleep(1)
        costs = {}
        try:
            status, rent, contribution = inspect_transfer(session, row['url'], retry_after=retry_after,
                                                         references=references, costs=costs)
        except (requests.RequestException, ValueError, AttributeError, TypeError):
            status, rent, contribution = 'unavailable', None, None
        stats['checked'] += 1
        stats[status] += 1
        if status not in ('active', 'reserved', 'sold', 'expired', 'not_transfer'):
            stats['failed'] += 1
            consecutive_failures += 1
            if status == 'blocked' or consecutive_failures >= 5:
                stats['stopped'] = True
                break
            continue
        consecutive_failures = 0
        if rent is not None:
            stats[f'{status}_with_rent'] += 1
        if isinstance(contribution, ComparableContribution):
            stats[f'{status}_with_comparable'] += 1
        elif isinstance(contribution, ContributionEstimate):
            stats[f'{status}_with_estimate'] += 1
        elif isinstance(contribution, OriginalContribution):
            stats[f'{status}_with_original_contribution'] += 1
        elif contribution is not None:
            stats[f'{status}_with_contribution'] += 1
        if apply:
            updated = handler.record_transfer_check(row, status, rent, contribution, **costs)
            stats['updated' if updated else 'changed_since_read'] += 1
    # Do not replay an observation over a concurrent update. The next pass
    # reads both the saved record and the publisher's page again.
    if conflicts := stats['changed_since_read']:
        print(f"::warning::{conflicts} transfer {'update' if conflicts == 1 else 'updates'} skipped "
              "because the saved data changed. Eligible ads will be checked again next run.", flush=True)
    return dict(stats)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--apply', action='store_true', help='Save advertised rents, contributions and availability (default is a dry run)')
    args = parser.parse_args()
    if not os.getenv('MONGODB_URI'):
        parser.error('MONGODB_URI is required')
    db = MongoDBHandler(uri=os.environ['MONGODB_URI'], maintain_indexes=False)
    try:
        if db.collection is None:
            raise SystemExit('Database unavailable')
        with paced_session(db) as session:
            results = refresh(db, session, apply=args.apply)
        print('Transfer rent check', 'applied' if args.apply else 'preview', results, flush=True)
        # A small queue can tolerate one miss if another ad was confirmed.
        # Never report success after a block, a stopped pass or a total outage.
        failed, checked = results['failed'], results['checked']
        if failed:
            message = f'{failed} of {checked} source checks failed. Unconfirmed records were left unchanged.'
            if results.get('stopped') or failed == checked or failed > max(1, checked // 10):
                raise SystemExit(message)
            print(f'::warning::{message}', flush=True)
    except WillhabenPaused as exc:
        raise SystemExit(f'{exc}. Leaving remaining transfers due.') from None
    finally:
        db.close()
