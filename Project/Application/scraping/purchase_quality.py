"""Evidence from an individual property ad, never a district-wide default."""
import re
from urllib.parse import parse_qs, urlsplit

_AUCTION = re.compile(r'\b(?:zwangs)?versteigerung(?:sobjekt)?\b|\bbieterverfahren\b|\bversteigerungstermin\b', re.I)
_STATION = r'\b(?:U[- ]?Bahn(?:[- ]?Station)?|U[12346])\b'
_WALK = r'(?<![\d.,–-])(\d{1,2})\s*(?:Geh[- ]?min(?:uten?)?\.?|Min(?:uten?)?\.?\s+zu\s+Fu(?:ß|ss))\b'
_WALKS = [
    re.compile(_STATION + r'\s*(?:in|:|ist in|ca\.?)?\s*(?:ca\.?\s*)?' + _WALK, re.I),
    re.compile(_WALK + r'\s+(?:(?:bis\s+)?zu[rm]?|bis)\s+(?:der\s+)?' + _STATION, re.I),
]


def auction_ad(url, title):
    return bool(re.search(r'/expose/(?:123zwangsversteigerung|asyndrom)/', url or '', re.I)
                or _AUCTION.search(title or ''))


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


def ad_text(soup, title):
    """Use only the ad's headline and description, excluding recommendations."""
    description = soup.select_one('[itemprop="description"], .detail-description, .objektbeschreibung')
    if not description:
        description = soup.select_one('meta[name="description"]')
    return ' '.join((title or '', (description.get('content') or description.get_text(' ', strip=True))
                     if description else ''))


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
    for row in sorted(rows, key=lambda x: x.get('processed_at') or 0, reverse=True):
        if (row.get('is_genossenschaft') or row.get('coop_kind') == 'private_transfer'
                or auction_ad(row.get('url'), row.get('title'))):
            continue
        key = purchase_key(row)
        if key in seen:
            continue
        seen.add(key)
        if row.get('ubahn_walk_source') != 'listing':
            row['ubahn_walk_minutes'] = None
        yield row
