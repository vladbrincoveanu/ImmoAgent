"""Recheck the advertised prices of active Vienna apartment sales, independently of discovery."""
import argparse
import logging
import math
import os
import re
import time
from collections import Counter, defaultdict
from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import datetime, timezone
from decimal import Decimal, ROUND_HALF_UP
from urllib.parse import urljoin, urlsplit

import requests
from bs4 import BeautifulSoup

from Application.bank_scoring import compute_bank_score
from Application.helpers.listing_validator import validated_detail_url
from Application.helpers.utils import estimate_betriebskosten
from Application.profile_scoring import profile_score_fields
from Application.scraping.derstandard_scraper import DerStandardScraper
from Application.scraping.immo_kurier_scraper import ImmoKurierScraper, dibeo_price, summary_area, summary_fields
from Application.scraping.portal_scraper import number, parse_ad, text
from Application.scraping.purchase_identity import advert_id
from Application.scraping.purchase_quality import PORTALS, detail_link, timestamp_seconds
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


def dibeo_correction(soup, row, ask):
    """Match each stored URL against the advertised unit, including legacy area parsing errors."""
    address = ImmoKurierScraper._structured_address(soup)
    if not address or address['city'].lower() != 'wien' or address['postal_code'] != row.get('bezirk'):
        return None
    summary = summary_fields(soup)
    rooms = next((number(v.removesuffix(' Zimmer')) for v in summary if v.endswith(' Zimmer')), None)
    if rooms and row.get('rooms') and rooms != row['rooms']:
        return None

    area = summary_area(soup)
    stored = row.get('area_m2')
    same_title = text(soup.h1) == row.get('title')
    if not area:
        # A development may disclose only an enquiry, with no individual floor plan.
        if current(row) != ask and not (same_title and ask[1]):
            return None
    elif area != stored:
        # The old whole-page regex joined e.g. street number 64 to 45,58 m².
        sizes = [text(label.find_next_sibling(class_='attribute-value')).split(' (')[0]
                 for label in soup.select('.attribute-title') if text(label) == 'Wohnfläche']
        if len(sizes) != 1 or number(sizes[0]) != area or not stored:
            return None
        street = (row.get('address') or '').split(',')[0]
        same_street = street and street != row['bezirk'] + ' Wien' and street in text(soup)
        rounded = Decimal(str(area)).quantize(Decimal(1) if stored % 1 == 0 else Decimal('0.1'), ROUND_HALF_UP)
        previous = soup.select_one('.article-params.stylized').find_previous(string=re.compile(r'\S'))
        prefix = re.search(r'(\d+)\s*$', previous or '')
        joined = same_title and prefix and float(prefix[1] + str(area)) == stored
        rounding = (rooms and rooms == row.get('rooms') and rounded == Decimal(str(stored))
                    and (same_title or same_street))
        disclosure_only = same_title and ask[1] and not row.get('price_total') and rooms == row.get('rooms')
        if not joined:
            if not (rounding or disclosure_only):
                return None
            if current(row) == ask or disclosure_only:
                area = stored
    return {'area': area, 'misread': current(row) != ask and misread_amount(soup, row, ask)}


def misread_amount(soup, row, ask):
    """Require the old number in a specific non-asking-price field before excluding it."""
    old = row.get('price_total')
    verified = timestamp_seconds(row.get('price_checked_at'))
    if not old or (verified and verified >= (timestamp_seconds(row.get('processed_at')) or 0)):
        return False
    label = (r'Nebenkosten|Reparaturfonds|Sonstige Preisangaben ab|Preis der Wohnungen von|'
             r'Kaufpreise starten ab|Garagenparkplatz: ab|Garagenparkplatz erworben werden\. Kaufpreis Eigennutzer:'
             if ask[1] else r'Kaufpreis \(netto\)')
    for node in soup.select('.attribute-value, .article-description-text'):
        value = ' '.join(re.sub('<[^>]*>', ' ', text(node)).split())
        for amount in re.findall(rf'(?:{label})\s*(?:EUR|€)\s*([\d.]+(?:,\d+)?)', value):
            if number(amount.rstrip('.')) == old:
                return True
    return False


def portal_page(session, source, url):
    response = session.get(url, timeout=15, allow_redirects=False)
    if response.status_code in (301, 302, 307, 308) and source in PORTALS:
        target = detail_link(source, urljoin(url, response.headers.get('Location', '')), absolute=True)
        if target and target != url and advert_id(source, target) == advert_id(source, url):
            time.sleep(1)
            url = target
            response = session.get(url, timeout=15, allow_redirects=False)
    if response.status_code in (202, 403, 429):
        raise SourcePaused
    if response.status_code == 200:
        soup = BeautifulSoup(response.content, 'html.parser')
        if validated_detail_url(url, soup, final_url=response.url):
            return soup


def portal_price(soup, row, url):
    source = row['source_enum']
    if source == 'immo_kurier':
        return dibeo_price(soup, url)
    if source == 'derstandard':
        details = DerStandardScraper.structured_sale(soup, url)
    else:
        listing = parse_ad(source, url, soup)
        details = vars(listing) if listing else None
    if not details or details.get('bezirk') != row.get('bezirk'):
        return None
    if details.get('area_m2') == row.get('area_m2'):
        return current(details)
    # FindMyHome sometimes revises an area without changing the sale terms.
    if (source == 'findmyhome' and current(details) == current(row) and row.get('rooms')
            and details.get('rooms') == row['rooms'] and details['title'] == row.get('title')):
        link = soup.select_one('link[rel=canonical][href]')
        canonical = urlsplit(link['href']) if link else None
        if (canonical and canonical.hostname in ('www.findmyhome.at', 'findmyhome.at')
                and canonical.path == urlsplit(url).path and details['title'].endswith('Objektnr. ' + canonical.path[1:])):
            return current(row)


def read_portal(session, copies):
    row = copies[0]
    source, url = row['source_enum'], row['url']
    if source == 'immo_kurier':
        url = 'https://www.dibeo.at/expose/' + advert_id(source, url).split(':')[1]
    time.sleep(1)
    soup = portal_page(session, source, url)
    ask = portal_price(soup, row, url) if soup else None
    if source != 'immo_kurier' or not ask:
        return ask, soup
    # Confirm a changed ask or area twice before correcting any of the ad's URLs.
    area = summary_area(soup)
    if any(current(r) != ask or (area and area != r.get('area_m2')) for r in copies):
        time.sleep(1)
        confirmation = portal_page(session, source, url)
        if (not confirmation or dibeo_price(confirmation, url) != ask
                or summary_fields(confirmation) != summary_fields(soup)):
            return None, None
        soup = confirmation
    return ask, soup


class SourcePaused(Exception):
    """Do not retry a publisher challenge in this run."""


def bank_fields(row):
    listing = Listing(url=row['url'], source=Source(row['source_enum']))
    vars(listing).update(row)
    return vars(compute_bank_score(listing))


def stale_calculations(row):
    price, area, rate = row.get('price_total'), row.get('area_m2'), row.get('price_per_m2')
    if price and area:
        if rate is None or abs(rate * area - price) > max(1, area * .01):
            return True
    elif rate is not None and not price:
        return True
    if area and row.get('betriebskosten_estimated'):
        costs = estimate_betriebskosten(area)
        if row.get('betriebskosten') != costs['total_incl_vat'] or row.get('betriebskosten_breakdown') != costs:
            return True
    bank = bank_fields(row)
    return any(row.get(k) != bank[k] for k in ('estimated_down_pct', 'estimated_down_pct_kimv', 'estimated_equity_eur'))


def price_fields(row, ask, checked, *, area=None, misread=False):
    price, enquiry = ask
    area = area or row.get('area_m2')
    incoming = dict(price_total=price, price_on_request=enquiry, processed_at=checked, area_m2=area)
    # Existing verified prices can have stale calculations even outside the import band.
    if current(row) != ask or area != row.get('area_m2'):
        if not is_valid_listing_data({**row, **incoming}, require_purchase_fields=True)[0]:
            return None
    incoming['price_per_m2'] = price / area if price and area else None
    bank = bank_fields({**row, **incoming})
    fields = handle_fingerprint_match(row, {**incoming, **bank})
    # Older fingerprint-only writes sometimes copied another unit's ask and
    # rate without a full scrape. Restoring the verified ask isn't a new sale event.
    history = row.get('price_history') or []
    if (history and price and history[-1].get('price_total') == price
            and row.get('price_total') and row.get('price_per_m2')
            and abs(row['price_per_m2'] * row['area_m2'] - row['price_total']) > 1
            and (timestamp_seconds(history[-1].get('recorded_at')) or 0) > (timestamp_seconds(row.get('processed_at')) or 0)):
        fields.pop('price_history', None)
    fields.update(bank, price_checked_at=checked, price_per_m2=incoming['price_per_m2'])
    if area != row.get('area_m2'):
        fields['area_m2'] = area
    if area and row.get('betriebskosten_estimated'):
        costs = estimate_betriebskosten(area)
        fields.update(betriebskosten=costs['total_incl_vat'], betriebskosten_breakdown=costs)
    if current(row) != ask:
        fields.update(history_fields(row, incoming))
        if misread:
            fields.pop('price_history', None)
            if not history and row.get('price_at_scrape') in (None, row.get('price_total')):
                fields['price_at_scrape'] = price
    fields.update(profile_score_fields({**row, **fields}))
    fields['score'] = fields['scores']['default']
    return fields


def current(row):
    return row.get('price_total'), bool(row.get('price_on_request'))


def record(mongo, row, ask, checked, apply, confirmed, *, area=None, misread=False):
    if not ask or ask == (None, False):
        return 'unverified'
    if (timestamp_seconds(row.get('price_checked_at')) or 0) > checked.timestamp():
        return 'raced'
    if current(row) == ask and area in (None, row.get('area_m2')) and not stale_calculations(row):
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
    fields = price_fields(full, ask, checked, area=area, misread=misread)
    if not fields:
        return 'unverified'
    if apply and not mongo.correct_purchase_price(full, fields):
        return 'raced'
    return 'changed' if current(row) != ask else 'recalculated'


def check_source(mongo, source, *, apply=False, deadline=math.inf, recent=False):
    stats = Counter(total=0)
    ads = defaultdict(list)
    identities = defaultdict(set)
    since = time.time() - 86400
    for row in mongo.sale_snapshots(source):
        key = advert_id(source, row.get('url'))
        # Even an already checked URL can contradict a new copy's unit or project.
        identities[key].add(tuple(row.get(k) for k in ('bezirk', 'unit_number', 'parent_project_id')))
        if recent and (timestamp_seconds(row.get('processed_at')) or 0) <= max(
                since, timestamp_seconds(row.get('price_checked_at')) or 0):
            continue
        stats['total'] += 1
        if key:
            ads[key].append(row)
        else:
            stats['unsupported'] += 1
    confirmed = []

    def flush():
        if apply and confirmed:
            stats['checkpoint_conflict'] += len(confirmed) - mongo.confirm_prices(confirmed)
        confirmed.clear()

    def save(row, ask, checked, **changes):
        stats[record(mongo, row, ask, checked, apply, confirmed, **changes)] += 1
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
                if len(identities[key]) > 1:
                    stats['unverified'] += len(copies)
                    continue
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
                        ask, soup = read_portal(session, copies)
                except WillhabenPaused:
                    raise
                except (requests.RequestException, RuntimeError, ValueError, TypeError, KeyError, AttributeError):
                    ask = None
                checked = datetime.now(timezone.utc)
                for copy in copies:
                    if source == 'immo_kurier' and ask:
                        changes = dibeo_correction(soup, copy, ask)
                        if changes is None:
                            stats['unverified'] += 1
                        else:
                            save(copy, ask, checked, **changes)
                    else:
                        save(copy, ask if copy.get('area_m2') == row.get('area_m2') else None, checked)
    except (WillhabenPaused, SourcePaused):
        stats['blocked'] = 1
    finally:
        flush()
    return stats


def run(mongo, sources, apply, *, recent=False):
    deadline = time.monotonic() + 290 * 60
    verified = total = 0
    failed = []
    with ThreadPoolExecutor(max_workers=len(sources)) as pool:
        jobs = {pool.submit(check_source, mongo, source, apply=apply, deadline=deadline, recent=recent): source
                for source in sources}
        for job in as_completed(jobs):
            source = jobs[job]
            try:
                stats = job.result()
            except Exception:
                logging.exception('Price check failed for %s', source)
                failed.append(source)
                continue
            count = stats['changed'] + stats['recalculated'] + stats['unchanged'] - stats['checkpoint_conflict']
            verified += count
            total += stats['total']
            print(('::warning::' if count < stats['total'] else '') + f'{source} {dict(stats)}')
    if failed or (total and verified <= 0):
        raise SystemExit(f'Incomplete price run. Failed sources {failed}, confirmed {verified} of {total}')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--apply', action='store_true', help='Save verified results (default is dry run)')
    parser.add_argument('--source', choices=SOURCES)
    parser.add_argument('--recent', action='store_true', help='Only check new or refreshed ads from the past day')
    parser.add_argument('--group', action='store_true', help='Only reconcile property identities')
    args = parser.parse_args()
    db = MongoDBHandler(uri=os.environ['MONGODB_URI'], maintain_indexes=False)
    try:
        if args.group:
            print(db.group_purchases(apply=args.apply))
        else:
            run(db, [args.source] if args.source else SOURCES, args.apply, recent=args.recent)
    finally:
        db.close()
