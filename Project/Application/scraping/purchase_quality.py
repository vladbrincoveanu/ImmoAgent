"""Evidence from an individual property ad, never a district-wide default."""
import json
import math
import re
import time
from datetime import datetime, timezone
from urllib.parse import parse_qs, urljoin, urlsplit

AUCTION_URL = re.compile(r'/expose/(?:123zwangsversteigerung|asyndrom)/', re.I)
AUCTION_TITLE = re.compile(r'\b(?:zwangs)?versteigerung(?:sobjekt)?\b|\bbieterverfahren\b|\bversteigerungstermin\b', re.I)
EPOCH_SCALES = (1, 1_000, 1_000_000, 1_000_000_000)  # seconds through nanoseconds
CLOCK_SKEW_SECONDS = 300
# Keep the year of a quarter, season or month.
AVAILABLE_DATE = (r'(?:(?:(?:\d{1,2}\.|Anfang|Mitte|Ende)\s*)?(?:Q[1-4](?:\s*[/–-]\s*Q[1-4])?|[A-Za-zÄäÜü]+)[\s./-]*20\d\d|'
                  r'20\d\d-\d\d-\d\d|\d{1,2}\.\d{1,2}\.\d{2,4}|\d{1,2}[./]20\d\d)')
_STATION = r'\b(?:U[- ]?Bahn(?:[- ]?Station)?|U[12346])\b'
_WALK = r'(?<![\d.,–-])(\d{1,2})\s*(?:Geh[- ]?min(?:uten?)?\.?|Min(?:uten?)?\.?\s+zu\s+Fu(?:ß|ss))\b'
_WALKS = [
    re.compile(_STATION + r'\s*(?:in|:|ist in|ca\.?)?\s*(?:ca\.?\s*)?' + _WALK, re.I),
    re.compile(_WALK + r'\s+(?:(?:bis\s+)?zu[rm]?|bis)\s+(?:der\s+)?' + _STATION, re.I),
]

# Only individual ads on the publisher's own host, including on backlog retries.
NEWSPAPERS = {
    'nachrichten': 'immobilien.nachrichten.at',
    'immo_sn': 'immo.sn.at',
    'tips': 'immobilien.tips.at',
}
PORTALS = {
    'wohnnet': ('https://www.wohnnet.at/immobilien/wohnungen-kaufen/wien/',
                r'/immobilien/[\w-]+-kauf-[\w-]+-\d+'),
    'findmyhome': ('https://www.findmyhome.at/immo/wohnung-kaufen/wien', r'/\d{6,}'),
    **{source: (f'https://{host}/kaufen/wohnung/wien', r'/immobilien/[\w-]+-[A-Z0-9]{6,}')
       for source, host in NEWSPAPERS.items()},
    'ohne_makler': ('https://www.ohne-makler.at/immobilien/wohnung-kaufen/wien/', r'/immobilie/\d+/'),
}
_DETAIL_PREFIXES = {
    'willhaben': ('https://www.willhaben.at/iad/immobilien/d/',),
    'immo_kurier': ('https://www.dibeo.at/expose/',),
    'derstandard': ('https://immobilien.derstandard.at/detail/',
                    'https://immobilien.derstandard.at/immobiliendetail/',
                    'https://immobilien.derstandard.at/immobiliensuche/neubau/detail/'),
}
PURCHASE_SOURCES = (*_DETAIL_PREFIXES, *PORTALS)


def detail_link(source, href, *, absolute=False):
    if not isinstance(href, str):
        return None
    base, path = PORTALS[source]
    try:
        link = urlsplit(href if absolute else urljoin(base, href))
    except ValueError:
        return None
    if link.scheme != 'https' or link.netloc != urlsplit(base).netloc:
        return None
    # Match the publisher's slash convention before deduplication and storage.
    target = link.path.removesuffix('/') + ('/' if path.endswith('/') else '')
    if re.fullmatch(path, target):
        return link._replace(path=target, query='', fragment='').geturl()


def timestamp_seconds(value):
    """Read UTC dates, ISO strings and modern Unix epochs at s, ms, µs or ns precision."""
    if isinstance(value, str):
        try:
            value = datetime.fromisoformat(value)
        except ValueError:
            return None
    if isinstance(value, datetime):
        # PyMongo returns naive UTC by default, regardless of the host timezone.
        if value.tzinfo is None:
            value = value.replace(tzinfo=timezone.utc)
        value = value.timestamp()
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return None
    if not 0 < value < 253_402_300_800 * EPOCH_SCALES[-1] or not math.isfinite(value):
        return None
    # Listing observations postdate September 2001 (1 billion Unix seconds).
    # Pick the unit before converting to avoid rounding an integer epoch twice.
    for scale in reversed(EPOCH_SCALES):
        if value >= 1_000_000_000 * scale:
            return value / scale
    return value


def observation_seconds(value):
    """A bad source clock cannot make a stale listing current."""
    stamp = timestamp_seconds(value)
    if stamp is None or stamp > time.time() + CLOCK_SKEW_SECONDS:
        return None
    return stamp


def verified_return(existing, *, url, validated_url, processed_at):
    """Only an exact, freshly validated detail page can reopen a withdrawn ad."""
    observed = observation_seconds(processed_at)
    if not url or validated_url != url or observed is None:
        return False
    if existing.get('taken_at') is None:
        return True
    withdrawn = timestamp_seconds(existing['taken_at'])
    return withdrawn is not None and observed > withdrawn


def auction_ad(url, title):
    return bool(AUCTION_URL.search(url or '') or AUCTION_TITLE.search(title or ''))


def retry_detail_url(source, url):
    """Match only the publisher URLs our detail retry worker can revisit."""
    if not isinstance(url, str) or auction_ad(url, None):
        return None
    if source in PORTALS:
        return detail_link(source, url, absolute=True)
    return url if url.startswith(_DETAIL_PREFIXES.get(source, ())) else None


def removed_redirect(url):
    """Dibeo redirects withdrawn ads to an HTTP 200 advertiser directory."""
    if not isinstance(url, str):
        return False
    parsed = urlsplit(url)
    return (parsed.hostname in ('www.dibeo.at', 'dibeo.at')
            and '1' in parse_qs(parsed.query).get('entityRemoved', []))


def set_advertised_walk(listing, text):
    # Require explicit walking units and a direct connection to a U-Bahn.
    # A train ride, a bus stop or proximity to a district centroid is insufficient.
    matches = [int(m[1]) for pattern in _WALKS for m in pattern.finditer(text or '') if int(m[1]) > 0]
    listing.ubahn_walk_minutes = min(matches, default=None)
    listing.ubahn_walk_source = 'listing' if matches else None


def dibeo_purchase_body(soup, listing=None):
    """The visible description can be a 600-character preview. Match the embedded ad by ID."""
    state = soup.select_one('script#ng-state[type="application/json"]')
    canonical = soup.select_one('link[rel="canonical"][href]')
    if not state or not canonical:
        return None
    target = urlsplit(canonical['href'])
    match = re.fullmatch(r'/expose/(?:[^/]+/)?(\d+)/?', target.path)
    if target.hostname not in ('www.dibeo.at', 'dibeo.at') or not match:
        return None
    try:
        entries = json.loads(state.get_text())
    except (ValueError, TypeError):
        return None
    for entry in entries.values() if isinstance(entries, dict) else ():
        response = entry.get('b') if isinstance(entry, dict) else None
        ad = response.get('realEstate') if isinstance(response, dict) else None
        if not isinstance(ad, dict) or str(ad.get('id')) != match[1]:
            continue
        if listing is not None:
            # Missing checkboxes and default false values are not disclosures.
            if (ad.get('equipment') or {}).get('elevator') is True:
                listing.lift_present = True
            if (ad.get('advantages') or {}).get('commissionFree') is True:
                listing.is_provisionsfrei = True
            if ad.get('availableNow') is True and not getattr(listing, 'available_from', None):
                listing.available_from = 'sofort'
            if any((ad.get('openSpace') or {}).get(key) for key in ('balconyCount', 'terraceCount', 'loggiaCount')):
                listing.balcony_terrace = True
        fields = ad.get('adFields')
        details = fields.get('description') if isinstance(fields, dict) else None
        parts = [ad.get('description')]
        if isinstance(details, dict):
            parts.extend(details.get(key) for key in ('description', 'equipment', 'otherInfo'))
        from bs4 import BeautifulSoup
        return '\n'.join(dict.fromkeys(BeautifulSoup(value, 'html.parser').get_text(' ', strip=True)
                                        if '<' in value else value.strip()
                                        for value in parts if isinstance(value, str) and value.strip())) or None
    return None


def set_advertised_details(listing, soup):
    """Use only the ad's headline and description, excluding recommendations."""
    description = soup.select_one('.article-description-text, .detail-description, .objektbeschreibung') or soup.select_one('[itemprop="description"]')
    if not description:
        description = soup.select_one('meta[name="description"]')
    body = (description.get('content') or description.get_text(' ', strip=True)) if description else ''
    listing.purchase_description = dibeo_purchase_body(soup, listing) or body.strip() or None
    set_advertised_walk(listing, f"{listing.title or ''} {listing.purchase_description or ''}")


def willhaben_purchase_body(attrs):
    """The JSON description is the headline. Keep the unit's own prose and fee clauses separate."""
    from bs4 import BeautifulSoup
    parts = []
    for field in ('DESCRIPTION', 'GENERAL_TEXT_ADVERT/Sonstiges', 'GENERAL_TEXT_ADVERT/Preis - Detailinformation',
                  'GENERAL_TEXT_ADVERT/Zusatzinformationen', 'ESTATE_PRICE/PRICE_DESCRIPTION', 'ADDITIONAL_COST/FEE'):
        for raw in attrs.get(field) or ():
            if not isinstance(raw, str):
                continue
            # Preserve paragraph boundaries without splitting inline amounts and labels.
            raw = re.sub(r'</(?:p|li|div)>|<br\s*/?>', r'\g<0>\n', raw, flags=re.I)
            text = BeautifulSoup(raw, 'html.parser').get_text(' ', strip=False)
            text = '\n'.join(' '.join(line.split()) for line in text.splitlines() if line.strip())
            if text:
                parts.append(('Provision: ' if field == 'ADDITIONAL_COST/FEE' else '') + text)
    return '\n'.join(dict.fromkeys(parts)) or None


def purchase_tenure_fields(existing, incoming):
    """Merge a partial scrape only after the URL or exact repost has matched."""
    def text(row, field):
        value = row.get(field)
        return value.strip() if isinstance(value, str) else ''

    body = text(incoming, 'purchase_description')
    if not body and (not text(incoming, 'description') or text(incoming, 'description') == text(incoming, 'title')):
        # Keep the last body for tenure matching only. Copying it into description
        # would also revive old commission claims and change notification rules.
        body = text(existing, 'purchase_description') or text(existing, 'description')

    features = incoming.get('special_features')
    if features is None:
        features = existing.get('special_features') or []

    availability = ('available_from', 'availability_status')
    # A new availability statement supersedes the older status and vice versa.
    source = incoming if any(text(incoming, field) for field in availability) else existing
    return {
        'purchase_description': body or None,
        'special_features': features,
        'available_from': text(source, 'available_from') or None,
        'availability_status': text(source, 'availability_status') or None,
    }


def purchase_key(row):
    """Group exact reposts without conflating numbered units in a development."""
    def text(key):
        return str(row.get(key) or '').strip().lower()
    if not (text('title') and row.get('area_m2') and row.get('bezirk') and row.get('rooms')):
        return row.get('url') or row.get('_id')
    unit = text('unit_number')
    return (text('title'), text('address'), row['bezirk'], row['rooms'], row.get('floor'),
            row['area_m2'], unit, None if unit and text('address') else row.get('price_total'))


def distinct_purchases(rows):
    seen = set()
    observations = ((observation_seconds(row.get('processed_at')), row) for row in rows)
    dated = (pair for pair in observations if pair[0] is not None)
    for _, row in sorted(dated, key=lambda pair: pair[0], reverse=True):
        if (row.get('is_genossenschaft') or row.get('coop_kind') == 'private_transfer'
                or auction_ad(row.get('url'), row.get('title'))):
            continue
        key = row.get('property_id') or purchase_key(row)
        if key in seen:
            continue
        seen.add(key)
        yield dict(row, ubahn_walk_minutes=row.get('ubahn_walk_minutes')
                   if row.get('ubahn_walk_source') == 'listing' else None)


def willhaben_advert_details(soup):
    """Read the current ad's metadata without loading the crawler or its integrations."""
    script = soup.find('script', id='__NEXT_DATA__')
    if not script or not script.string:
        return {}
    try:
        data = json.loads(script.string)
    except ValueError:
        return {}
    for field in ('props', 'pageProps', 'advertDetails'):
        if not isinstance(data, dict):
            return {}
        data = data.get(field)
    return data if isinstance(data, dict) else {}


def advertised_agency(soup, advert=None):
    """Only labelled companies, never a contact person, page footer or portal brand."""
    def company(value):
        if not isinstance(value, str):
            return None
        name = ' '.join(value.split())
        if 2 <= len(name) <= 100 and not re.search(r'@|https?://|\d{6}', name, re.I):
            return name
        return None

    for key in ('advertiserInfo', 'contactDetails', 'advertiser'):
        info = (advert or {}).get(key)
        if isinstance(info, dict) and (name := company(info.get('companyName'))):
            return name
    tag = soup.select_one('[data-testid="contact-box-company-name"], [itemprop="seller"] [itemprop="legalName"], '
                          '[itemprop="broker"] [itemprop="legalName"]')
    if tag and (name := company(tag.get('content') or tag.get_text(' ', strip=True))):
        return name
    for script in soup.select('script[type="application/ld+json"]'):
        try:
            data = json.loads(script.string or '')
        except ValueError:
            continue
        nodes = data.get('@graph', [data]) if isinstance(data, dict) else data
        for node in nodes if isinstance(nodes, list) else []:
            if not isinstance(node, dict):
                continue
            offer = node.get('offers')
            for item in (node, offer if isinstance(offer, dict) else {}):
                seller = item.get('seller') or item.get('broker')
                if isinstance(seller, dict) and seller.get('@type') in ('Organization', 'RealEstateAgent'):
                    if name := company(seller.get('legalName') or seller.get('name')):
                        return name
    return None
