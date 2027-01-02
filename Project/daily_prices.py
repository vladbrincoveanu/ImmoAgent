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
from urllib.parse import parse_qs, urljoin, urlsplit

import requests
from bs4 import BeautifulSoup
from selenium.common.exceptions import TimeoutException

from Application.bank_scoring import compute_bank_score
from Application.cleanup import OFFLINE, _response_state, willhaben_detail_state
from Application.scraping.energy_certificate import PURCHASE_DETAIL
from Application.helpers.listing_validator import validated_detail_url
from Application.helpers.utils import estimate_betriebskosten
from Application.profile_scoring import profile_score_fields
from Application.sale_statistics import daily_statistics, needs_check, window_start
from Application.scraping.ad_photos import WILLHABEN_PHOTOS, ad_photos
from Application.scraping.derstandard_scraper import DerStandardScraper
from Application.scraping.immo_kurier_scraper import (
    ImmoKurierScraper, dibeo_price, purchase_label, summary_area, summary_fields,
)
from Application.scraping.portal_scraper import number, parse_ad, text
from Application.scraping.purchase_identity import advert_id
from Application.scraping.purchase_quality import PORTALS, PURCHASE_SOURCES, detail_link, removed_redirect, timestamp_seconds
from Application.scraping.willhaben_rate import WillhabenPaused
from Application.scraping.willhaben_scraper import WillhabenScraper
from Domain.brand import AGENT, SITE
from Domain.listing import Listing
from Domain.sources import Source
from Integration.mongodb_handler import (
    MongoDBHandler, handle_fingerprint_match, history_fields, is_valid_listing_data,
)
from repair_willhaben_prices import catalogue_page, parse_unit


SOURCES = tuple(source for source in PURCHASE_SOURCES if source != 'derstandard')
READ_ERRORS = (requests.RequestException, TimeoutException, RuntimeError, ValueError, TypeError, KeyError, AttributeError)


def catalogue(scraper, deadline):
    """Use the citywide index for unchanged asks only. Always verify changes on the unit."""
    if time.monotonic() >= deadline:
        return {}
    first = catalogue_page(scraper, 1)
    result = {}
    for page in range(1, math.ceil(first['rowsFound'] / first['rowsRequested']) + 1):
        if time.monotonic() >= deadline:
            break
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
            photos = [WILLHABEN_PHOTOS + name for name in fields.get('ALL_IMAGE_URLS', '').split(';') if name]
            result[key] = (url, (price, enquiry), checked, photos)
    return result


def willhaben_price(scraper, row, url, photos=None):
    response = scraper._fetch_with_retry(url)
    match = re.fullmatch(PURCHASE_DETAIL['willhaben'], url)
    if response is None:
        return None
    if response.status_code == 200 and advert_id('willhaben', response.url) == f'willhaben:{match[1]}':
        url = response.url  # A title change can redirect to a new slug for this same ad.
    state = _response_state(url, response, match)
    if state == 'removed':
        raise Withdrawn(url=url if response.status_code in (404, 410) else None)
    if state != 'reachable':
        return None
    try:
        soup, ad = parse_unit(scraper, row, url, response)
    except RuntimeError:
        # A terminal notice can fail normal active-page validation.
        state = willhaben_detail_state(response.content, match)
        if state in OFFLINE:
            raise Withdrawn(state)
        return None
    if photos is not None:
        photos[:] = ad_photos('willhaben', ad, url)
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
    room_conflict = rooms and row.get('rooms') and rooms != row['rooms']
    area = summary_area(soup)
    stored = row.get('area_m2')
    same_title = text(soup.h1) == row.get('title')
    if not area or area != stored or room_conflict:
        sizes = [text(label.find_next_sibling(class_='attribute-value')).split(' (')[0]
                 for label in soup.select('.attribute-title') if text(label) == 'Wohnfläche']
        key = advert_id('immo_kurier', row['url'])
        product = next((p for p in ImmoKurierScraper._json_ld_objects(soup)
                        if p.get('@type') == 'Product' and 'immo_kurier:' + str(p.get('sku')) == key), None)
        same_photo = product and row.get('image_url') and product.get('image') == row['image_url']
        # Older imports rounded the headline size even when both area fields have decimals.
        # Keep the original room count and require the very same offer on its canonical URL.
        if ((room_conflict or not rooms) and area and stored and stored % 1 == 0 and 0 < abs(area - stored) < 1
                and len(sizes) == 1 and number(sizes[0]) == area and ask[0] and current(row) == ask
                and same_title and same_photo and row['url'] == 'https://www.dibeo.at/expose/' + key.split(':')[1]
                and soup.find('link', rel='canonical', href=row['url'])):
            return {'area': area, 'misread': False}
        if room_conflict:
            # Some headlines count rooms differently from the details. Confirm only
            # an unchanged ask when the same ad and both living-area fields agree.
            if (ask[0] and current(row) == ask and row.get('title') and same_title and same_photo
                    and area and area == stored and len(sizes) == 1 and number(sizes[0]) == area):
                return {'area': area, 'misread': False}
            return None
        same_address = address.get('value') == row.get('address') and address.get('value') != row['bezirk'] + ' Wien'
        matched = same_title and rooms == row.get('rooms') and product and (same_photo or same_address)
    if not area:
        # Some ads publish a price without a floor plan. Never manufacture a unit size.
        if stored is None and matched and sizes == ['keine Angabe']:
            return {'without_area': True}
        if current(row) != ask and not (same_title and ask[1]):
            return None
    elif area != stored:
        # The old whole-page regex joined e.g. street number 64 to 45,58 m².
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
            if (rounding and current(row) == ask) or disclosure_only:
                area = stored
            elif same_title and f'{stored:g}'.replace('.', ',') + ' m²' in row['title'] and round(stored, 1) == area:
                area = stored  # The headline can be more precise than the rounded area field.
            elif not (rounding or (matched and current(row) == ask)):
                return None
    return {'area': area, 'misread': current(row) != ask and misread_amount(soup, row, ask)}


def dibeo_alias(soup, row, canonical, ask):
    """Only reconcile a legacy redirect with a separately verified, active copy of this exact ad."""
    url = canonical['url']
    if (row['url'] == url or not ask[0] or current(canonical) != ask
            or any(row.get(k) != canonical.get(k) for k in ('address', 'floor', 'unit_number', 'parent_project_id', 'bezirk'))
            or not soup.find('link', rel='canonical', href=url) or text(soup.h1) != canonical.get('title')
            or not canonical.get('image_url') or not dibeo_correction(soup, canonical, ask)):
        return None
    products = [p for p in ImmoKurierScraper._json_ld_objects(soup) if p.get('@type') == 'Product']
    if (len(products) != 1 or str(products[0].get('sku')) != url.rsplit('/', 1)[1]
            or products[0].get('image') != canonical['image_url']):
        return None
    summary = summary_fields(soup)
    if not summary or summary[-1] != purchase_label(soup):
        return None
    sizes = [text(label.find_next_sibling(class_='attribute-value')) for label in soup.select('.attribute-title')
             if text(label) == 'Wohnfläche']
    area = summary_area(soup)
    rooms = next((number(v.removesuffix(' Zimmer')) for v in summary if v.endswith(' Zimmer')), None)
    if rooms and rooms != canonical.get('rooms'):
        return None
    if area:
        rounded = Decimal(str(area)).quantize(1, ROUND_HALF_UP)
        if canonical.get('area_m2') not in (area, rounded) or len(sizes) != 1 or number(sizes[0].split(' (')[0]) != area:
            return None
        if rooms and [number(n) for n in re.findall(r'\(([\d.,]+) Zimmer\)', sizes[0])] != [rooms]:
            return None
    else:
        # Without a structured size, only retain the old area when the description confirms it.
        description = text(soup.select_one('.article-description-text'))
        sizes_in_text = re.findall(r'(\d+(?:,\d+)?)\s*m²\s*Wohnnutzfläche\b', description)
        if (sizes != ['keine Angabe'] or not rooms or rooms != row.get('rooms') or not row.get('area_m2')
                or [number(n) for n in sizes_in_text] != [row['area_m2']]):
            return None
    image = row.get('image_url') or ''
    asset = re.match(r'https://asset\.dibeo\.at/\d+/[a-z0-9]{32}/', image)
    same_photo = image == canonical['image_url'] or (asset and any(
        n['srcset'].startswith(asset[0]) for n in soup.select('bb-thumbnails picture source[srcset]')))
    same_title = row.get('title') == canonical['title']
    if current(row) != ask:
        if not same_photo or not rooms or (area and not same_title):
            return None
    elif not (same_photo or same_title):
        # A redirect and an unchanged offer can corroborate the price alone.
        # Never copy physical details between units on that evidence.
        if (rooms and rooms == row.get('rooms')) or (area and area == row.get('area_m2')):
            return {}
        return None
    return {'area': area, 'rooms': rooms}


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


class Withdrawn(Exception):
    """The publisher explicitly ended this ad. Never infer a sale from a removal."""

    def __init__(self, reason='removed', *, url=None):
        self.reason = reason
        self.url = url  # A missing page alone only closes that exact URL.


def standard_offer(scraper, row, photos=None):
    url = row['url']
    try:
        html = scraper.get_page_with_selenium(url)
    except RuntimeError as error:
        # Discovery's renderer rejects challenges and blank pages.
        raise SourcePaused from error
    if scraper.driver.current_url != url:
        return None
    soup = BeautifulSoup(html, 'html.parser')
    if (text(soup.h1) == 'Bei uns findest du viel, nur diese Seite nicht...'
            and text(soup.p) == 'Leider ist die Seite, nach der du suchst, nicht mehr verfügbar.'
            and not soup.select_one('script[type="application/ld+json"]')):
        raise Withdrawn(url=url)
    canonical = soup.select_one('link[rel=canonical]')
    if not canonical or canonical.get('href') != url or not validated_detail_url(url, soup, final_url=url):
        return None
    details = DerStandardScraper.structured_sale(soup, url)
    if not details or details['bezirk'] != row.get('bezirk'):
        return None
    if details['rooms'] and row.get('rooms') and details['rooms'] != row['rooms']:
        return None
    labels = defaultdict(list)
    for item in soup.select('.sc-metadata-item'):
        labels[text(item.select_one('.sc-metadata-label')).rstrip(':')].append(text(item.select_one('.sc-metadata-value')))
    if photos is not None:
        photos[:] = details['image_urls']
    ask = current(details)
    prices = labels['Kaufpreis']
    if len(prices) != 1:
        return None
    if ask[1]:
        if not re.fullmatch(r'(?:(?:Kauf)?preis\s+)?(?:auf Anfrage|nach Vereinbarung)', prices[0], re.I):
            return None
    elif not ask[0] or number(prices[0]) != ask[0]:
        return None
    area = details['area_m2']
    if area != row.get('area_m2'):
        sizes = labels['Wohnfläche']
        if (not area or len(sizes) != 1 or number(sizes[0]) != area or not row.get('rooms')
                or any(details.get(k) != row.get(k) for k in ('title', 'address', 'rooms', 'floor'))):
            return None
    return ask, area


def read_standard(scraper, row, photos=None):
    """Verify changed fields and the publisher's missing-page notice on a second load."""
    try:
        offer = standard_offer(scraper, row, photos)
    except Withdrawn:
        standard_offer(scraper, row)  # Only another explicit removal propagates.
        return None
    if offer and offer != (current(row), row.get('area_m2')):
        try:
            if standard_offer(scraper, row) != offer:
                return None
        except Withdrawn:
            return None
    return offer


def fetch(session, url):
    time.sleep(1)
    try:
        response = session.get(url, timeout=15, allow_redirects=False)
    except (requests.ConnectionError, requests.Timeout) as error:
        # Some publishers drop every connection from a runner. Ten in a row is an outage, not a bad ad.
        session.unreachable = getattr(session, 'unreachable', 0) + 1
        if session.unreachable >= 10:
            raise SourcePaused from error
        raise
    session.unreachable = 0
    if response.status_code in (202, 403, 429):
        raise SourcePaused
    return response


def wohnnet_card(link, ident, district):
    """Keep enough evidence to confirm an unchanged ask when the detail redirects."""
    title = text(link.select_one('p.h4'))
    if not (link.get('data-id') == link.get('data-stat-id') == ident
            and title and title == link.get('data-title') == link.get('title')
            and {'Kauf', 'Wohnung'} <= {text(n) for n in link.select('span.badge')}
            and district + ' Wien' in text(link)):
        return None
    fields = [text(n.parent) for n in link.select('.realty-detail-area-rooms b')]
    photos = [p for img in link.select('.realty-image img[src]')
              for p in parse_qs(urlsplit(img['src']).query).get('path', [])]
    if (len(fields) != 3 or len(photos) != 1 or not fields[0].endswith(' m²') or not fields[1].endswith(' Zimmer')
            or not fields[2].endswith(' €') or fields[2] != text(link.select_one('.realty-detail-area-rooms .text-right b'))):
        return None
    return (urljoin('https://www.wohnnet.at', link['href']), title, photos[0],
            number(fields[0]), number(fields[1].removesuffix(' Zimmer')), number(fields[2]))


def wohnnet_sales(session, district, deadline):
    """Only trust a complete district sale catalogue. Results can move between pages."""
    base = f'https://www.wohnnet.at/immobilien/wohnungen-kaufen/{district}-wien/'
    ads = {}
    total = None
    page = 1
    while time.monotonic() < deadline:
        response = fetch(session, base if page == 1 else f'{base}?seite={page}')
        if response.status_code != 200:
            return None
        soup = BeautifulSoup(response.content, 'html.parser')
        heading = re.search(r'([0-9.]+) Eigentumswohnungen in ' + district + r' Wien\b', text(soup.title))
        if not heading or (total is not None and number(heading[1]) != total):
            return None
        total = number(heading[1])
        before = len(ads)
        for link in soup.select('section#result a[href]'):
            match = re.fullmatch(r'/immobilien/[^/?#]+-kauf-(?:[^/?#]+-)?([0-9]{7,})/?', link['href'])
            if match:
                ident = match[1]
                ads[ident] = None if ident in ads else wohnnet_card(link, ident, district)
        if len(ads) == before:
            return None
        if not any(re.search(r'[?&]seite=' + str(page + 1) + r'\b', a['href']) for a in soup.select('a[href]')):
            return ads if len(ads) == total else None
        page += 1


def wohnnet_redirect(session, row, target, catalogues, deadline):
    district = row.get('bezirk')
    if not re.fullmatch(r'1(?:0[1-9]|1[0-9]|2[0-3])0', district or '') or target not in {
        f'https://www.wohnnet.at/immobilien/{kind}/{district}-wien/'
        for kind in ('wohnungen', 'erdgeschosswohnungen', 'dachgeschosswohnungen')
    }:
        return None
    again = fetch(session, row['url'])
    if again.status_code != 301 or urljoin(row['url'], again.headers.get('Location', '')) != target:
        return None
    if district not in catalogues:
        first = wohnnet_sales(session, district, deadline)
        second = first and wohnnet_sales(session, district, deadline)
        catalogues[district] = (first, second)
    first, second = catalogues[district]
    if not first or not second or first.keys() != second.keys():
        return None
    ident = advert_id('wohnnet', row['url']).split(':')[1]
    if ident not in first:
        raise Withdrawn
    if row.get('price_total') and not row.get('price_on_request') and row.get('rooms') and row.get('area_m2'):
        area = Decimal(str(row['area_m2'])).quantize(1, ROUND_HALF_UP)
        photo = urlsplit(row.get('image_url') or '').path
        if photo and first[ident] == second[ident] == (row['url'], row.get('title'), photo, area,
                                                      row['rooms'], row['price_total']):
            return current(row)


def portal_page(session, source, url, response=None):
    if response is None:
        response = fetch(session, url)
    if response.status_code in (301, 302, 307, 308) and source in PORTALS:
        target = detail_link(source, urljoin(url, response.headers.get('Location', '')), absolute=True)
        if target and target != url and advert_id(source, target) == advert_id(source, url):
            url = target
            response = fetch(session, url)
    if response.status_code in (404, 410) and response.url == url:
        raise Withdrawn(url=url)
    if source == 'immo_kurier' and response.status_code in (301, 302, 307, 308):
        if removed_redirect(urljoin(url, response.headers.get('Location', ''))):
            raise Withdrawn
    if response.status_code == 200:
        soup = BeautifulSoup(response.content, 'html.parser')
        if validated_detail_url(url, soup, final_url=response.url):
            return soup


def portal_price(soup, row, url):
    source = row['source_enum']
    if source == 'immo_kurier':
        return dibeo_price(soup, url)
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


def read_portal(session, copies, catalogues, deadline, *, verified=(), photos=None):
    row = copies[0]
    source, url = row['source_enum'], row['url']
    if source == 'immo_kurier':
        url = 'https://www.dibeo.at/expose/' + advert_id(source, url).split(':')[1]
    try:
        response = fetch(session, url)
        if source == 'wohnnet' and response.status_code == 301:
            target = urljoin(url, response.headers.get('Location', ''))
            if not detail_link(source, target, absolute=True):
                ask = wohnnet_redirect(session, row, target, catalogues, deadline)
                return ask, None
        soup = portal_page(session, source, url, response)
    except Withdrawn as event:
        # A synthetic Dibeo shortcut can disappear while the stored detail is live.
        if source != 'immo_kurier' or not event.url or any(r['url'] == event.url for r in copies):
            raise
        url = row['url']
        soup = portal_page(session, source, url)
    if soup and photos is not None:
        photos[:] = ad_photos(source, soup, url)
    ask = portal_price(soup, row, url) if soup else None
    if source != 'immo_kurier' or not ask:
        return ask, None
    corrections = {r['url']: dibeo_correction(soup, r, ask) for r in copies}
    canonical = next((r for r in verified if r['url'] == url), None)
    aliases = [r for r in copies if canonical and corrections[r['url']] is None]
    # Confirm a changed ask or area twice before correcting any of the ad's URLs.
    area = summary_area(soup)
    if aliases or any(current(r) != ask or (area and area != r.get('area_m2')) for r in copies):
        try:
            confirmation = portal_page(session, source, url)
        except Withdrawn:
            return None, None
        if (not confirmation or dibeo_price(confirmation, url) != ask
                or summary_fields(confirmation) != summary_fields(soup)
                or any(corrections[r['url']] != dibeo_correction(confirmation, r, ask) for r in copies)):
            return None, None
        for r in aliases:
            change = dibeo_alias(soup, r, canonical, ask)
            if change is not None and change == dibeo_alias(confirmation, r, canonical, ask):
                redirect = fetch(session, r['url'])
                if redirect.status_code == 301 and urljoin(r['url'], redirect.headers.get('Location', '')) == url:
                    corrections[r['url']] = change
    return ask, corrections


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


def price_fields(row, ask, checked, *, area=None, misread=False, without_area=False):
    price, enquiry = ask
    area = area or row.get('area_m2')
    incoming = dict(price_total=price, price_on_request=enquiry, processed_at=checked, area_m2=area)
    # Existing verified prices can have stale calculations even outside the import band.
    if current(row) != ask or area != row.get('area_m2'):
        partial = without_area and row['source_enum'] == 'immo_kurier' and area is None
        if not partial and not is_valid_listing_data({**row, **incoming}, require_purchase_fields=True)[0]:
            return None
    incoming['price_per_m2'] = price / area if price and area else None
    bank = bank_fields({**row, **incoming})
    fields = handle_fingerprint_match(row, {**incoming, **bank})
    # Older fingerprint-only writes sometimes copied another unit's ask and
    # rate without a full scrape. Restoring the verified ask isn't a new sale event.
    history = row.get('price_history') or []
    if (history and price and history[-1].get('price_total') == price
            and row.get('price_total') and row.get('price_per_m2') and row.get('area_m2')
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


def record(mongo, row, ask, checked, apply, confirmed, *, area=None, rooms=None, misread=False, without_area=False):
    if not ask or ask == (None, False):
        return 'unverified'
    if (timestamp_seconds(row.get('price_checked_at')) or 0) > checked.timestamp():
        return 'raced'
    if (current(row) == ask and area in (None, row.get('area_m2')) and rooms in (None, row.get('rooms'))
            and not stale_calculations(row)):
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
    inputs = dict(full, rooms=rooms) if rooms is not None else full
    fields = price_fields(inputs, ask, checked, area=area, misread=misread, without_area=without_area)
    if not fields:
        return 'unverified'
    if rooms is not None and rooms != full.get('rooms'):
        fields['rooms'] = rooms
    if apply and not mongo.correct_purchase_price(full, fields):
        return 'raced'
    return 'changed' if current(row) != ask else 'recalculated'


def check_source(mongo, source, *, apply=False, deadline=math.inf, recent=False):
    stats = Counter(total=0)
    ads = defaultdict(list)
    active = defaultdict(list)
    start = window_start(datetime.now(timezone.utc))
    for row in mongo.sale_snapshots(source):
        key = advert_id(source, row.get('url'))
        # A terminal status applies to every URL of this publisher's ad, including
        # copies that already had a price check earlier in the same window.
        if key:
            active[key].append(row)
        if recent and not needs_check(row, start):
            continue
        stats['total'] += 1
        if key:
            ads[key].append(row)
        else:
            stats['unsupported'] += 1
    confirmed = []
    galleries = {}

    def flush():
        if apply and confirmed:
            stats['checkpoint_conflict'] += len(confirmed) - mongo.confirm_prices(confirmed)
        confirmed.clear()
        if apply and galleries:
            mongo.save_photos(galleries)
        galleries.clear()

    def save(row, ask, checked, **changes):
        stats[record(mongo, row, ask, checked, apply, confirmed, **changes)] += 1
        if len(confirmed) >= 250:
            flush()

    def withdraw(targets, reason):
        checked = datetime.now(timezone.utc)
        removed = [(copy, reason, checked) for copy in targets]
        saved = mongo.record_availability(removed) if apply else len(removed)
        stats['removed'] += saved
        stats['raced'] += len(removed) - saved

    catalogues = {}
    renderer = None
    try:
        index = {}
        if source == 'willhaben' and ads:
            scraper = WillhabenScraper(config={'criteria': {}}, mongo=mongo)
            index = catalogue(scraper, deadline)
            galleries.update({url: photos for url, _, _, photos in index.values()})
        if source == 'derstandard' and ads:
            renderer = DerStandardScraper(config={'criteria': {}}, mongo=mongo)
            if not renderer.driver:
                raise RuntimeError('derStandard requires the discovery renderer')
            renderer.driver.set_page_load_timeout(35)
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
                identities = {(r.get('bezirk'), r.get('unit_number'), r.get('parent_project_id')) for r in active[key]}
                if len(identities) > 1:
                    stats['unverified'] += len(copies)
                    continue
                row = copies[0]
                url = row['url']
                if key in index:
                    url, hint, checked, photos = index[key]
                    galleries.update((r['url'], photos) for r in copies)
                    if hint != (None, False) and all(current(r) == hint for r in copies):
                        for r in copies:
                            save(r, hint, checked)
                        continue
                area = None
                photos = []
                try:
                    if source == 'willhaben':
                        ask = willhaben_price(scraper, row, url, photos)
                    elif renderer:
                        offer = read_standard(renderer, row, photos)
                        ask, area = offer or (None, None)
                    elif source == 'wohnnet':
                        # A card confirms one exact URL. A later withdrawal can supersede them all.
                        offers = {}
                        for copy in copies:
                            try:
                                offers[copy['url']], _ = read_portal(session, [copy], catalogues, deadline, photos=photos)
                            except Withdrawn as event:
                                if not event.url:
                                    raise
                                if event.url == copy['url']:
                                    offers[copy['url']] = event
                            except READ_ERRORS:
                                continue
                    else:
                        verified = [r for r in active[key] if recent and not needs_check(r, start)]
                        ask, corrections = read_portal(session, copies, catalogues, deadline, verified=verified,
                                                       photos=photos)
                except Withdrawn as event:
                    if event.url:
                        targets = [r for r in copies if r['url'] == event.url]
                        stats['unverified'] += len(copies) - len(targets)
                        if not targets:
                            continue
                    else:
                        targets = active[key]
                        stats['total'] += len(targets) - len(copies)
                    withdraw(targets, event.reason)
                    continue
                except WillhabenPaused:
                    raise
                except READ_ERRORS:
                    ask = None
                checked = datetime.now(timezone.utc)
                if photos:
                    galleries.update((r['url'], photos) for r in copies)
                for copy in copies:
                    if source == 'wohnnet':
                        offer = offers.get(copy['url'])
                        if isinstance(offer, Withdrawn):
                            withdraw([copy], offer.reason)
                        else:
                            save(copy, offer, checked)
                    elif source == 'immo_kurier' and ask:
                        changes = corrections[copy['url']]
                        if changes is None:
                            stats['unverified'] += 1
                        else:
                            save(copy, ask, checked, **changes)
                    else:
                        save(copy, ask if copy.get('area_m2') == row.get('area_m2') else None, checked, area=area)
    except (WillhabenPaused, SourcePaused):
        stats['blocked'] = 1
    finally:
        flush()
        if renderer and renderer.driver:
            renderer.driver.quit()
            renderer.driver = None
    return stats


def run(mongo, sources, apply, *, recent=False):
    deadline = time.monotonic() + 290 * 60
    failed = []
    with ThreadPoolExecutor(max_workers=len(sources)) as pool:
        # Discovery can refresh even a completely checked source while slower sites finish.
        # Reread all eligible sources once, sharing the deadline and respecting publisher pauses.
        for retry in ((False, True) if apply else (False,)):
            if retry:
                if time.monotonic() >= deadline:
                    break
                print('Checking for missed ads and concurrent imports')
            jobs = {pool.submit(check_source, mongo, source, apply=apply, deadline=deadline,
                                recent=recent or retry): source for source in sources if source not in failed}
            for job in as_completed(jobs):
                source = jobs[job]
                try:
                    stats = job.result()
                except Exception:
                    logging.exception('Price check failed for %s', source)
                    failed.append(source)
                    continue
                count = stats['changed'] + stats['recalculated'] + stats['unchanged'] - stats['checkpoint_conflict']
                count += stats['removed']
                due = stats['total'] - stats['unsupported']
                if stats['blocked'] or stats['timeout'] or (not count and due and (retry or not apply)):
                    failed.append(source)
                print(('::warning::' if count < due else '') + f'{source} {dict(stats)}')
    if failed:
        raise SystemExit(f'Incomplete price run. Failed sources {failed}')


def group(mongo, *, apply):
    for _ in range(2):
        result = mongo.group_purchases(apply=apply)
        print(result)
        if not apply or result['updates'] == result['saved']:
            return
    raise SystemExit('Property links still conflicted with imports after a fresh read')


def report(mongo, *, apply):
    """Assess the persisted state of every listing URL, including duplicates of verified homes."""
    active_sources = (row for row in mongo.sale_snapshots() if row['source_enum'] in SOURCES)
    summary = daily_statistics(active_sources, datetime.now(timezone.utc))
    print(summary)
    if apply:
        mongo.save_price_day(summary)
        pending = {s: counts['pending'] for s, counts in summary['sources'].items() if counts.get('pending')}
        if pending:
            raise SystemExit(f'Unverified sale ads after reconciliation: {pending}')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--apply', action='store_true', help='Save verified results (default is dry run)')
    parser.add_argument('--source', choices=SOURCES)
    parser.add_argument('--recent', action='store_true', help='Catch up on missed checks and newer imports')
    parser.add_argument('--stats', action='store_true', help='Summarize this overnight check and its catch-up')
    parser.add_argument('--group', action='store_true', help='Only reconcile property identities')
    args = parser.parse_args()
    db = MongoDBHandler(uri=os.environ['MONGODB_URI'], maintain_indexes=False)
    try:
        if args.stats:
            report(db, apply=args.apply)
        elif args.group:
            group(db, apply=args.apply)
        else:
            run(db, [args.source] if args.source else SOURCES, args.apply, recent=args.recent)
    finally:
        db.close()
