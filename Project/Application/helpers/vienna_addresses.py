"""Offline lookups of advertised Vienna addresses. See scripts/build_vienna_addresses.py."""
import gzip
import hashlib
import json
import logging
import math
import re
import time
import unicodedata
import zlib
from functools import lru_cache
from pathlib import Path
from typing import NamedTuple

from .utils import ViennaDistrictHelper

INDEX = Path(__file__).resolve().parents[3] / 'dashboard/data/vienna-addresses.json.gz'
BOUNDARIES = INDEX.parents[1] / 'public/vienna-districts.geojson'
_UNACCENTED = str.maketrans('áéèë', 'aeee')


class AddressIndex(NamedTuple):
    streets: dict
    pin_bounds: dict
    boundaries: dict


def _read_address_index() -> AddressIndex:
    manifest = json.loads(INDEX.with_name('vienna-index.json').read_text(encoding='utf8'))
    payload = gzip.decompress(INDEX.read_bytes())
    if hashlib.sha256(payload).hexdigest() != manifest['sha256']:
        raise ValueError("Address index checksum mismatch")
    bounds = manifest['pinBounds']
    if not (48 <= bounds['south'] < bounds['north'] <= 48.5 and 16 <= bounds['west'] < bounds['east'] <= 17):
        raise ValueError("Invalid Vienna pin bounds")
    geo = json.loads(BOUNDARIES.read_text(encoding='utf8'))
    boundaries = {f['properties']['bezirk']: f['geometry']['coordinates'] for f in geo['features']
                  if f['geometry']['type'] == 'Polygon' and f['geometry']['coordinates']}
    if boundaries.keys() != manifest['districtCentres'].keys():
        raise ValueError("Incomplete Vienna district boundaries")
    streets = json.loads(payload)
    # Plain spellings are aliases only where they identify one street in this postcode.
    aliases = {}
    for key, houses in streets.items():
        alias = key.translate(_UNACCENTED).replace('ä', 'ae').replace('ö', 'oe').replace('ü', 'ue')
        if alias not in streets:
            aliases[alias] = None if alias in aliases else houses
    streets.update({alias: houses for alias, houses in aliases.items() if houses})
    return AddressIndex(streets, bounds, boundaries)


@lru_cache(maxsize=1)
def load_address_index() -> AddressIndex:
    """Retry the local files together and cache only a verified snapshot."""
    for attempt in range(1, 4):
        try:
            return _read_address_index()
        except (OSError, ValueError, EOFError, zlib.error, KeyError, TypeError) as exc:
            if attempt == 3:
                raise RuntimeError(f"Vienna address index unavailable at {INDEX} after 3 attempts. "
                                   "Check the district boundaries and rebuild with uv run scripts/build_vienna_addresses.py") from exc
            logging.warning("Vienna address index read %d/3 failed (%s). Retrying in %ds.", attempt, exc, attempt)
            time.sleep(attempt)


def publisher_in_district(coords, postcode):
    """Allow small offsets from the advertised district, without moving the pin."""
    index = load_address_index()
    lat, lon = coords['lat'], coords['lon']
    inside = False
    for ring in index.boundaries.get(str(postcode), []):
        for (x1, y1), (x2, y2) in zip(ring, ring[1:]):
            # Count eastward crossings, including holes. Accept points within
            # the buffer of the nearest point on any edge in local metres.
            if (y1 > lat) != (y2 > lat) and lon < x1 + (lat - y1) * (x2 - x1) / (y2 - y1):
                inside = not inside
            dx, dy = (x2 - x1) * 74300, (y2 - y1) * 111200
            px, py = (lon - x1) * 74300, (lat - y1) * 111200
            t = max(0, min(1, (px * dx + py * dy) / (dx * dx + dy * dy or 1)))
            if math.hypot(px - t * dx, py - t * dy) <= index.pin_bounds['districtBufferM']:
                return True
    return inside


def _street_key(street):
    name = re.sub(r'str\.$', 'strasse', street.casefold())
    name = re.sub(r'([ -])g\.$', r'\1gasse', name)
    return re.sub(r'[\s.\-]', '', name)


def _houses(code, key):
    streets = load_address_index().streets
    return streets.get(code + key) or streets.get(code + key.translate(_UNACCENTED))


def _known_street(key):
    return any(_houses(str(code), key) for code in range(1010, 1240, 10))


_OTHER_LOCATION = re.compile(
    r'(?:kontakt|büro|makler|besichtigung|treffpunkt|office|schule|kindergarten|supermarkt|apotheke|haltestelle|station)\b',
    re.I)
_NEARBY = re.compile(r'\b(?:nähe|nahe|unweit|gegenüber|nächst|neben|near)\b', re.I)


def _district_postcode(line):
    """Treat portal district metadata as such only if both number and name agree."""
    normalized = (line.lower().replace('&auml;', 'ä').replace('&ouml;', 'ö')
                  .replace('&uuml;', 'ü').replace('&szlig;', 'ß'))
    match = re.fullmatch(r'(?:wien, ?)?([0-9]{1,2})\. bezirk, ?(.+)', normalized)
    if not match or not 1 <= int(match[1]) <= 23:
        return ''
    code = f'1{int(match[1]):02}0'
    return code if match[2] == ViennaDistrictHelper.get_district_name(code).lower() else ''


def address_postcode(address):
    if not isinstance(address, str) or len(address) > 250:
        return ''
    postcode = re.search(r'\b[0-9]{4}\b', address)
    return postcode[0] if postcode else _district_postcode(_clean(address))


def _conflicting_district(text, code):
    return (any(c != code for c in re.findall(r'\b([0-9]{4}) Wien\b', text, re.I))
            or any(int(n) != int(code[1:3]) for n in re.findall(r'\b([0-9]{1,2})\. Bezirk\b', text, re.I)))


def _numbered_street(text):
    names = re.findall(r'(?<!\w)(?=([a-zäöüßáéèë.]+(?:[ -][a-zäöüßáéèë.]+)*) [0-9])', text, re.I)
    return (re.search(r'(?:gasse|stra(?:ße|sse)|str\.|weg|platz|allee|ring|zeile) [0-9]', text, re.I)
            or any(_known_street(_street_key(s)) for s in names))


def _street_names(text):
    for segment in re.split(r' ?\|+ ?| - |: ', text):
        name = re.split(r' (?:in der|an der|am) ', segment, flags=re.I)[-1]
        # The caller rejects conflicting postcodes before checking segments.
        name = re.sub(r'^["„“”!]*[0-9]{4} Wien,? |, ?[0-9]{4} Wien["„“”!]*$', '', name, flags=re.I).strip('"„“”!')
        if name and _known_street(_street_key(name)):
            yield name


def _headline(text, code):
    # A standalone project address may come first or follow a separator.
    match = re.search(
        r'(?:^| \|+ ?| - | in der | an der )["„“]*(?:[0-9]{4} Wien,? )?(?:(?:Neubau|Wohnoase|Lebensraum) )?'
        r'([a-zäöüßáéèë.]+(?:[ -][a-zäöüßáéèë.]+)*) ([0-9]{1,3}[a-z]?(?:-[0-9]{1,3}[a-z]?| ?- ?[a-z])?)'
        r'(?=$|["“”|]| [|#]| ?: | ?- (?![a-z](?:[^a-zäöüßáéèë0-9]|$))(?:[^0-9]|[0-9]+-Zi(?:mmer)?\b|[0-9]{4} Wien\b)|, [0-9]{4} Wien\b)', text, re.I)
    if not match:
        return None
    # Check both sides for competing streets across all of Vienna.
    before, after = text[:match.start()], text[match.end():]
    remaining = before + '|' + re.sub(r'^ ?[-:] ', '', after)
    street = re.split(r' (?:in der|an der) ', match[1], flags=re.I)[-1]
    houses = _houses(code, _street_key(street))
    if (_conflicting_district(text, code) or _numbered_street(remaining)
            or any(not houses or _houses(code, _street_key(name)) is not houses for name in _street_names(remaining))
            or re.match(r' ?\|+ ?[0-9]{1,3}[a-z]?(?:$| ?\|)', after, re.I)):
        return '', '', False
    context = before + ' ' + match[1]
    if _OTHER_LOCATION.search(context) or _NEARBY.search(re.split(r'[!|]', context)[-1]):
        return None
    return street, match[2].lower().replace(' ', ''), bool(re.search(r'\b[0-9]{4} Wien\b', text, re.I))


def _headline_street(text, code):
    """An explicit street or square may refine a district pin, never a doorway."""
    if _conflicting_district(text, code) or _OTHER_LOCATION.search(text) or _NEARBY.search(text):
        return None
    names = list(_street_names(text))
    if len(names) != 1 or _numbered_street(text):
        return None
    if (re.search(r'(?:gasse|straße|strasse|platz|allee|zeile|weg|ring)$', names[0], re.I)
            and _houses(code, _street_key(names[0]))):
        return names[0]
    return None


def _clean(text):
    text = unicodedata.normalize('NFC', text)
    return re.sub(r'\s+', ' ', re.sub(r'[–—‑]|--', '-', text)).strip()


# Up to four words directly before a house number. A count such as "3 Zimmer",
# "7 Busminuten" or "300 m" is not a house number.
_DESCRIBED = re.compile(
    r'(?<![\w.-])(?=((?:[a-zäöüßáéèë.]+[ -]){0,3}[a-zäöüßáéèë.]+) ([0-9]{1,3}[a-z]?(?:-[0-9]{1,3}[a-z]?)?)'
    r'(?![\w%€²]|-[a-z]{2})(?! ?(?:[0-9%€]|(?:m²|m2|m|km|zi|og)\b'
    r'|\w*(?:min|stat|halt|stopp|bahn|zimmer|jahr|uhr|stock|tage|woche|monat|wohnungen|einheiten|person|pl[aä]tz|meter))))',
    re.I)
# "68 + 70", "68 - 70", "68 / 70" and "17 A-C" name several doors. A compact "5/12" is door 5, flat 12.
_SEVERAL = re.compile(r' ?[+&|] ?[0-9]| ?- ?[0-9]| ?/ [0-9]| /[0-9]|(?: [a-z])? ?- ?[a-z]\b', re.I)
_COMPANY = re.compile(r'gmbh|rechtsanw|kanzlei|notar|treuh[aä]nd', re.I)


def description_address(text, code):
    """The one numbered street named in the ad body, if it lies in the advertised postcode."""
    if not isinstance(text, str):
        return None
    text = _clean(text)
    doors = {}
    for mention in _DESCRIBED.finditer(text):
        key = _street_key(mention[1])
        # The longest name wins: "Wiedner Hauptstraße 70" is not "Hauptstraße 70".
        if mention.end(1) in doors or not _known_street(key):
            continue
        before = text[max(0, mention.start() - 80):mention.start()]
        # New-build ads close with the trustee's own address: "... Rechtsanwälte GmbH, Schottenring 19".
        if _COMPANY.search(before[-40:]):
            continue
        postcode = (re.match(r',? ([0-9]{4}) Wien\b', text[mention.end(2):], re.I)
                    or re.search(r'\b([0-9]{4}) Wien[ ,|]+$', before, re.I))
        houses = _houses(code, key)
        after = text[mention.end(2):]
        # A separator starts a new phrase: "U-Bahn-Nähe | Erstbezug | Augasse 17" introduces no nearby place.
        intro = before.rsplit('|', 1)[-1]
        # A door elsewhere in Vienna, several doors, or one introduced as an office, school or stop, leaves no single home.
        if (not houses or (postcode and postcode[1] != code) or _SEVERAL.match(after)
                or _OTHER_LOCATION.search(intro) or _NEARBY.search(intro)
                or re.match(r'(?:,? [0-9]{4} Wien,?)? (?:ist|liegt|befindet sich)\b[^.!?|,]*'
                            r'\bunser\w* (?:büro|kanzlei|office|standort)', after, re.I)):
            return None
        doors[mention.end(1)] = id(houses), mention[2].lower(), mention[1]
    if len({door[:2] for door in doors.values()}) != 1:
        return None
    _, number, name = next(iter(doors.values()))
    # Willhaben text is stored in lower case, and project names are often set in capitals.
    return f'{name.title() if name.isupper() or name.islower() else name} {number}'


def headline_building(title, code):
    """Identify buildings to exclude from comparisons, never to assign a pin."""
    # In a headline “Thayagasse 1a | 3 Zimmer” names one building. In prose
    # a separator followed by a number can introduce a second house number.
    hit = _headline(_clean(title), code) if isinstance(title, str) else None
    if hit and hit[0]:
        return f'{hit[0]} {hit[1]}'
    return description_address(title, code)


def described_address(address, code, title, text, publisher=None):
    """A full address from the ad body, only when the advertised location and headline name no street."""
    code = str(code or '')
    if (not isinstance(text, str) or not re.fullmatch(r'1(?:0[1-9]|1[0-9]|2[0-3])0', code)
            or match_address(address, code, title, publisher=publisher)):
        return None
    # The headline keeps its own stricter rules, also where a portal repeats it in the body.
    heading = _clean(title) if isinstance(title, str) else ''
    body = re.sub(re.escape(heading), '|', _clean(text), flags=re.I) if heading else text
    found = description_address(body, code)
    # A headline naming another door, several doors or a nearby place contradicts it.
    if not found or (description_address(f'{heading} | {body}', code) or '').lower() != found.lower():
        return None
    # Read it as a headline: it may refine a district, never replace an advertised
    # street, and beside a publisher pin it must be a registered door within 250 m.
    line = f'{found}, {code} Wien'
    door = match_address(address, code, line, publisher=publisher)
    # The real headline must not change the pin once this is stored as the address.
    return line if door and match_address(line, code, title, publisher=publisher) == door else None


# Strip only known unit and floor suffixes, never an arbitrary second address.
_UNIT = re.compile(
    r'(?:(?: | ?[,/] ?)(?:Stg\.? ?[0-9]+ ?\| ?|Top|Stiege|Stg\.?|Haus|Apartment|Wohnung|Whg\.?|Tür|Tuer) ?[0-9]+[a-z]?'
    r'| ?/ ?(?:[0-9]+[a-z]?(?:[.-][0-9]+[a-z]?)?|K[0-9]{1,3}|RDB|EG|DG|OG)| - (?:EG|DG|OG)(?: - Wohnheim)?)$', re.I)


def match_address(address, bezirk, title=None, *, publisher=None):
    """Match one street in the advertised postcode. Never infer a missing number."""
    if address is None:
        address = ''
    if not isinstance(address, str) or len(address) > 250:
        return None
    text = _clean(address)
    code = str(bezirk or address_postcode(text))
    codes = re.findall(r'\b[0-9]{4}\b', text)
    if not re.fullmatch(r'1(?:0[1-9]|1[0-9]|2[0-3])0', code) or any(c != code for c in codes):
        return None
    name = ViennaDistrictHelper.get_district_name(code)
    # Strip a locality appended to a street only when all supplied parts agree.
    suffix = rf' {code} Wien, ?(?:0?{int(code[1:3])}\. Bezirk, ?)?{re.escape(name)}$'
    line = re.sub(suffix, '', text, flags=re.I)
    line = re.sub(rf'\b{code}\b(?: Wien\b)?', '', line, flags=re.I).strip(' ,')
    heading = _clean(title) if isinstance(title, str) and len(title) <= 300 else ''
    headline = _headline(heading, code)
    named = _district_postcode(line) == code
    from_title = not line or named or line.lower() == name.lower()
    if from_title:
        if headline:
            if not headline[0] or not (named or headline[2]):
                return None
            line = headline[0]
        else:
            line = None if publisher else _headline_street(heading, code)
            if not line:
                return None
    while unit := _UNIT.search(line):
        line = line[:unit.start()]
    # Compact spellings still have to match one registered entrance. Never
    # shorten a range such as 2 A-C to the separate door at number 2.
    line = re.sub(r'^Landstr\. Hauptstr\. *(?=[0-9])', 'Landstraßer Hauptstraße ', line, flags=re.I)
    line = re.sub(r' ([0-9]+) ?([a-z]) ?- ?([a-z])$', r' \1\2-\1\3', line, flags=re.I)
    match = re.fullmatch(r'([^,;/]+?) ([0-9]+(?: ?[a-z])?(?: ?- ?[0-9]+(?: ?[a-z])?)?)', line, re.I)
    key = _street_key(match[1] if match else line)
    if not key:
        return None
    houses = _houses(code, key)
    if not houses:
        return None
    number = match[2].lower().replace(' ', '') if match else ''
    if headline:
        candidate = _street_key(headline[0])
        if _houses(code, candidate) is houses:
            number = headline[1] if not number or number == headline[1] else ''
        elif not candidate or _known_street(candidate) or re.search(r'(?:gasse|strasse|weg|platz|allee|ring|zeile)$', candidate):
            number = ''
    entrance = houses.get(number) if number else None
    # Use the local metres per degree to veto a conflicting publisher pin.
    # Proximity alone never supplies a house number.
    if not match and publisher and entrance and math.hypot(
            (entrance[0] - publisher['lat']) * 111200, (entrance[1] - publisher['lon']) * 74300) > 250:
        number, entrance = '', None
    if from_title and publisher and not entrance:
        return None
    if entrance:
        return 'exact', entrance
    # Two distinct entrances can narrow a long street, never verify one door.
    if '-' in number:
        first, last = number.split('-')
        if first in houses and last in houses:
            return 'street', [(a + b) / 2 for a, b in zip(houses[first], houses[last])]
    return 'street', houses['']
