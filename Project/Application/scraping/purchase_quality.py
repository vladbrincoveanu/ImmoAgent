"""Evidence from an individual property ad, never a district-wide default."""
import math
import re
from datetime import datetime, timezone
from urllib.parse import parse_qs, urlsplit

AUCTION_URL = re.compile(r'/expose/(?:123zwangsversteigerung|asyndrom)/', re.I)
AUCTION_TITLE = re.compile(r'\b(?:zwangs)?versteigerung(?:sobjekt)?\b|\bbieterverfahren\b|\bversteigerungstermin\b', re.I)
_STATION = r'\b(?:U[- ]?Bahn(?:[- ]?Station)?|U[12346])\b'
_WALK = r'(?<![\d.,–-])(\d{1,2})\s*(?:Geh[- ]?min(?:uten?)?\.?|Min(?:uten?)?\.?\s+zu\s+Fu(?:ß|ss))\b'
_WALKS = [
    re.compile(_STATION + r'\s*(?:in|:|ist in|ca\.?)?\s*(?:ca\.?\s*)?' + _WALK, re.I),
    re.compile(_WALK + r'\s+(?:(?:bis\s+)?zu[rm]?|bis)\s+(?:der\s+)?' + _STATION, re.I),
]


def timestamp_seconds(value):
    """Read MongoDB UTC dates, ISO strings and Unix seconds or milliseconds."""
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
    # Reject unsupported micro/nanosecond epochs instead of treating them as
    # millisecond dates beyond the maximum representable year (9999).
    if not 0 < value < 253_402_300_800_000 or not math.isfinite(value):
        return None
    # Match the cutover used by the dashboard's coerceDateExpr.
    return value / 1000 if value >= 1_000_000_000_000 else value


def auction_ad(url, title):
    return bool(AUCTION_URL.search(url or '') or AUCTION_TITLE.search(title or ''))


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
    for row in sorted(rows, key=lambda x: timestamp_seconds(x.get('processed_at')) or 0, reverse=True):
        if (row.get('is_genossenschaft') or row.get('coop_kind') == 'private_transfer'
                or auction_ad(row.get('url'), row.get('title'))):
            continue
        key = purchase_key(row)
        if key in seen:
            continue
        seen.add(key)
        yield dict(row, ubahn_walk_minutes=row.get('ubahn_walk_minutes')
                   if row.get('ubahn_walk_source') == 'listing' else None)
