"""Recheck the advertised prices of active Vienna apartment sales, independently of discovery."""
import argparse
import logging
import math
import os
import time
from collections import Counter, defaultdict
from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import datetime, timezone
from urllib.parse import urljoin

import requests
from bs4 import BeautifulSoup

from Application.bank_scoring import compute_bank_score
from Application.helpers.listing_validator import validated_detail_url
from Application.profile_scoring import profile_score_fields
from Application.scraping.derstandard_scraper import DerStandardScraper
from Application.scraping.immo_kurier_scraper import ImmoKurierScraper, on_request, purchase_label
from Application.scraping.portal_scraper import number, parse_ad
from Application.scraping.purchase_identity import advert_id
from Application.scraping.purchase_quality import PORTALS, timestamp_seconds
from Application.scraping.willhaben_rate import WillhabenPaused
from Application.scraping.willhaben_scraper import WillhabenScraper
from Domain.brand import AGENT, SITE
from Domain.listing import Listing
from Domain.sources import Source
from Integration.mongodb_handler import (
    MongoDBHandler, handle_fingerprint_match, history_fields, is_valid_listing_data,
)
from repair_willhaben_prices import catalogue_page, verified_unit


SOURCES = ('willhaben', 'immo_kurier', 'derstandard', *PORTALS)


def catalogue(scraper):
    """Use the citywide index for unchanged asks only. Always verify changes on the unit."""
    first = catalogue_page(scraper, 1)
    result = {}
    for page in range(1, math.ceil(first['rowsFound'] / first['rowsRequested']) + 1):
        data = first if page == 1 else catalogue_page(scraper, page)
        checked = datetime.now(timezone.utc)
        for ad in data['advertSummaryList']['advertSummary']:
            if ad['adTypeId'] != 1:
                continue
            fields = {a['name']: str(a['values'][0]) for a in ad['attributes']['attribute'] if a.get('values')}
            url = 'https://www.willhaben.at/iad/' + fields.get('SEO_URL', '').lstrip('/')
            key = advert_id('willhaben', url)
            if key != f"willhaben:{ad['id']}":
                continue
            price = scraper._advertised_amount(fields.get('PRICE', ''))
            display = fields.get('PRICE_FOR_DISPLAY', '')
            enquiry = 'auf anfrage' in display.lower() and not price
            if price != scraper._advertised_amount(display) or fields.get('ESTATE_PRICE/ONENQUIRY') in ('1', 'true'):
                price = None
            result[key] = (url, (price, enquiry), checked)
    return result


def willhaben_price(scraper, row, url):
    soup, ad = verified_unit(scraper, row, url)
    attrs = scraper.extract_attributes_dict(soup)
    unit = (attrs.get('UNIT_NUMBER') or [None])[0]
    if (ad.get('adTypeId') != 1 or scraper.extract_bezirk(soup) != row.get('bezirk')
            or scraper.extract_area(soup) != row.get('area_m2')
            or (row.get('unit_number') and str(unit) != str(row['unit_number']))):
        return None
    price, enquiry = scraper._purchase_price(soup)
    if price:
        for key in ('PRICE', 'PRICE_FOR_DISPLAY'):
            if attrs.get(key) and scraper._advertised_amount(str(attrs[key][0])) != price:
                return None
    return price, enquiry


def dibeo_price(soup, url):
    # A detail page also carries prices of recommended apartments. Require this
    # ad's labelled Kaufpreis and its own EUR offer to agree.
    label = purchase_label(soup)
    if on_request(label):
        return None, True
    price = number(label)
    if not price:
        return None
    for data in ImmoKurierScraper._json_ld_objects(soup):
        offer = data.get('offers')
        if not isinstance(offer, dict) or offer.get('priceCurrency') != 'EUR':
            continue
        if (offer.get('url') and advert_id('immo_kurier', urljoin(url, offer['url'])) == advert_id('immo_kurier', url)
                and price == ImmoKurierScraper._parse_amount(offer.get('price'))):
            return price, False


def portal_price(session, row, url):
    source = row['source_enum']
    response = session.get(url, timeout=15, allow_redirects=False)
    if response.status_code in (202, 403, 429):
        raise SourcePaused
    if response.status_code != 200:
        return None
    soup = BeautifulSoup(response.content, 'html.parser')
    if not validated_detail_url(url, soup, final_url=response.url):
        return None
    if source == 'immo_kurier':
        return dibeo_price(soup, url)
    if source == 'derstandard':
        details = DerStandardScraper.structured_sale(soup, url)
    else:
        listing = parse_ad(source, url, soup)
        details = vars(listing) if listing else None
    if details and details.get('bezirk') == row.get('bezirk') and details.get('area_m2') == row.get('area_m2'):
        return details.get('price_total'), bool(details.get('price_on_request'))


class SourcePaused(Exception):
    """Do not retry a publisher challenge in this run."""


def price_fields(row, ask, checked):
    price, enquiry = ask
    incoming = dict(price_total=price, price_on_request=enquiry, processed_at=checked)
    if not is_valid_listing_data({**row, **incoming}, require_purchase_fields=True)[0]:
        return None
    incoming['price_per_m2'] = price / row['area_m2'] if price else None
    listing = Listing(url=row['url'], source=Source(row['source_enum']))
    vars(listing).update(row, **incoming)
    bank = vars(compute_bank_score(listing))
    fields = handle_fingerprint_match(row, {**incoming, **bank})
    # Older fingerprint-only writes sometimes copied another unit's ask and
    # rate without a full scrape. Restoring the verified ask isn't a new sale event.
    history = row.get('price_history') or []
    if (history and price and history[-1].get('price_total') == price
            and row.get('price_total') and row.get('price_per_m2')
            and abs(row['price_per_m2'] * row['area_m2'] - row['price_total']) > 1
            and (timestamp_seconds(history[-1].get('recorded_at')) or 0) > (timestamp_seconds(row.get('processed_at')) or 0)):
        fields.pop('price_history', None)
    fields.update(bank, price_checked_at=checked)
    fields.update(history_fields(row, incoming))
    fields.update(profile_score_fields({**row, **fields}))
    fields['score'] = fields['scores']['default']
    return fields


def current(row):
    return row.get('price_total'), bool(row.get('price_on_request'))


def record(mongo, row, ask, checked, apply, confirmed):
    if not ask or ask == (None, False):
        return 'unverified'
    if current(row) == ask:
        confirmed.append((row, checked))
        return 'unchanged'
    # Fetch the full scoring inputs only for real changes. Recheck the snapshot
    # after the HTTP request and again atomically with the history write.
    full = mongo.get_listing(row['url'])
    if (not full or any(full.get(k) != v for k, v in row.items())
            or full.get('listing_status') == 'taken' or full.get('url_is_valid') is False
            or full.get('is_genossenschaft') or full.get('coop_kind') == 'private_transfer'
            or (timestamp_seconds(full.get('processed_at')) or 0) > checked.timestamp()):
        return 'raced'
    fields = price_fields(full, ask, checked)
    if not fields:
        return 'unverified'
    if apply and not mongo.correct_purchase_price(full, fields):
        return 'raced'
    return 'changed'


def check_source(mongo, source, *, apply=False, deadline=math.inf):
    rows = mongo.sale_snapshots(source)
    stats = Counter(total=len(rows))
    ads = defaultdict(list)
    for row in rows:
        key = advert_id(source, row.get('url'))
        if key:
            ads[key].append(row)
        else:
            stats['unsupported'] += 1
    confirmed = []

    def flush():
        if apply and confirmed:
            stats['checkpoint_conflict'] += len(confirmed) - mongo.confirm_prices(confirmed)
        confirmed.clear()

    def save(row, ask, checked):
        stats[record(mongo, row, ask, checked, apply, confirmed)] += 1
        if len(confirmed) >= 250:
            flush()

    try:
        index = {}
        if source == 'willhaben' and ads:
            scraper = WillhabenScraper(config={'criteria': {}}, mongo=mongo)
            index = catalogue(scraper)
        # Process changed hints before ads missing from the index. A timeout
        # leaves the least recently verified ads first in tomorrow's queue.
        def order(key):
            return key not in index, min(timestamp_seconds(r.get('price_checked_at')) or 0 for r in ads[key])

        with requests.Session() as session:
            session.headers['User-Agent'] = f'{AGENT} (+{SITE})'
            for key in sorted(ads, key=order):
                if time.monotonic() >= deadline:
                    stats['timeout'] = 1
                    break
                copies = sorted(ads[key], key=lambda r: timestamp_seconds(r.get('processed_at')) or 0, reverse=True)
                row = copies[0]
                url = row['url']
                if key in index:
                    url, hint, checked = index[key]
                    if hint != (None, False) and all(current(r) == hint for r in copies):
                        for r in copies:
                            save(r, hint, checked)
                        continue
                try:
                    if source == 'willhaben':
                        ask = willhaben_price(scraper, row, url)
                    else:
                        time.sleep(1)
                        if source == 'immo_kurier':
                            url = 'https://www.dibeo.at/expose/' + key.split(':')[1]
                        ask = portal_price(session, row, url)
                except WillhabenPaused:
                    raise
                except (requests.RequestException, RuntimeError, ValueError, TypeError, KeyError, AttributeError):
                    ask = None
                checked = datetime.now(timezone.utc)
                for copy in copies:
                    same = all(copy.get(k) == row.get(k) for k in ('bezirk', 'area_m2', 'unit_number', 'parent_project_id'))
                    save(copy, ask if same else None, checked)
    except (WillhabenPaused, SourcePaused):
        stats['blocked'] = 1
    finally:
        flush()
    return stats


def run(mongo, sources, apply):
    deadline = time.monotonic() + 290 * 60
    verified = total = 0
    failed = []
    with ThreadPoolExecutor(max_workers=len(sources)) as pool:
        jobs = {pool.submit(check_source, mongo, source, apply=apply, deadline=deadline): source for source in sources}
        for job in as_completed(jobs):
            source = jobs[job]
            try:
                stats = job.result()
            except Exception:
                logging.exception('Price check failed for %s', source)
                failed.append(source)
                continue
            count = stats['changed'] + stats['unchanged'] - stats['checkpoint_conflict']
            verified += count
            total += stats['total']
            print(('::warning::' if count < stats['total'] else '') + f'{source} {dict(stats)}')
    if failed or (total and verified <= 0):
        raise SystemExit(f'Incomplete price run. Failed sources {failed}, confirmed {verified} of {total}')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--apply', action='store_true', help='Save verified results (default is dry run)')
    parser.add_argument('--source', choices=SOURCES)
    parser.add_argument('--group', action='store_true', help='Only reconcile property identities')
    args = parser.parse_args()
    db = MongoDBHandler(uri=os.environ['MONGODB_URI'], maintain_indexes=False)
    try:
        if args.group:
            print(db.group_purchases(apply=args.apply))
        else:
            run(db, [args.source] if args.source else SOURCES, args.apply)
    finally:
        db.close()
