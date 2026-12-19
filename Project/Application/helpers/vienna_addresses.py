"""Offline lookups of advertised Vienna addresses. See scripts/build_vienna_addresses.py."""
import gzip
import hashlib
import json
import logging
import re
import time
import unicodedata
import zlib
from functools import lru_cache
from pathlib import Path
from typing import NamedTuple

from .utils import ViennaDistrictHelper

INDEX = Path(__file__).resolve().parents[3] / 'dashboard/data/vienna-addresses.json.gz'


class AddressIndex(NamedTuple):
    streets: dict
    pin_bounds: dict


def _read_address_index() -> AddressIndex:
    manifest = json.loads(INDEX.with_name('vienna-index.json').read_text(encoding='utf8'))
    payload = gzip.decompress(INDEX.read_bytes())
    if hashlib.sha256(payload).hexdigest() != manifest['sha256']:
        raise ValueError("Address index checksum mismatch")
    bounds = manifest['pinBounds']
    if not (48 <= bounds['south'] < bounds['north'] <= 48.5 and 16 <= bounds['west'] < bounds['east'] <= 17):
        raise ValueError("Invalid Vienna pin bounds")
    streets = json.loads(payload)
    # Umlaut spellings are aliases only where they identify one street in this postcode.
    aliases = {}
    for key, houses in streets.items():
        alias = key.replace('ä', 'ae').replace('ö', 'oe').replace('ü', 'ue')
        if alias not in streets:
            aliases[alias] = None if alias in aliases else houses
    streets.update({alias: houses for alias, houses in aliases.items() if houses})
    return AddressIndex(streets, bounds)


@lru_cache(maxsize=1)
def load_address_index() -> AddressIndex:
    """Retry both local files together and cache only a verified snapshot."""
    for attempt in range(1, 4):
        try:
            return _read_address_index()
        except (OSError, ValueError, EOFError, zlib.error, KeyError, TypeError) as exc:
            if attempt == 3:
                raise RuntimeError(f"Vienna address index unavailable at {INDEX} after 3 attempts. "
                                   "Restore both files or run uv run scripts/build_vienna_addresses.py") from exc
            logging.warning("Vienna address index read %d/3 failed (%s). Retrying in %ds.", attempt, exc, attempt)
            time.sleep(attempt)


def _street_key(street):
    name = re.sub(r'str\.$', 'strasse', street.casefold())
    name = re.sub(r'([ -])g\.$', r'\1gasse', name)
    return re.sub(r'[\s.\-]', '', name)


def _known_street(key):
    streets = load_address_index().streets
    return any(f'{postcode}{key}' in streets for postcode in range(1010, 1240, 10))


def _headline(title, code):
    # Only the very start of a project title can supply a house number. A
    # stand-alone headline also needs a matching Vienna postcode in the title.
    if not isinstance(title, str) or len(title) > 300:
        return None
    text = _clean(title)
    match = re.match(
        r'^["„“]*(?:[0-9]{4} Wien,? )?(?:(?:Neubau|Wohnoase) )?([a-zäöüß. -]+?) ([0-9]{1,3}[a-z]?(?:-[0-9]{1,3}[a-z]?)?)'
        r'(?=$|["“”|]| [|#]| - [^0-9]|, [0-9]{4} Wien\b)', text, re.I)
    if not match:
        return None
    codes = re.findall(r'\b([0-9]{4}) Wien\b', text, re.I)
    # A second street address or postcode makes the evidence ambiguous.
    remaining = text[match.end():]
    numbered = re.findall(r'(?<!\w)(?=([a-zäöüß. -]+) [0-9])', remaining, re.I)
    if (any(c != code for c in codes) or any(_known_street(_street_key(s)) for s in numbered)
            or re.search(r'(?:gasse|stra(?:ße|sse)|str\.|weg|platz|allee|ring|zeile) [0-9]', remaining, re.I)):
        return '', '', False
    return match[1], match[2].lower(), bool(codes)


def _clean(text):
    text = unicodedata.normalize('NFC', text)
    return re.sub(r'\s+', ' ', re.sub(r'[–—‑]|--', '-', text)).strip()


# Strip only known unit and floor suffixes, never an arbitrary second address.
_UNIT = re.compile(
    r'(?:(?: | ?[,/] ?)(?:Top|Stiege|Stg\.?|Haus|Apartment|Wohnung|Whg\.?|Tür|Tuer) ?[0-9]+[a-z]?'
    r'| ?/ ?(?:[0-9]+[a-z]?(?:[.-][0-9]+[a-z]?)?|K[0-9]{1,3}|EG|DG|OG)| - (?:EG|DG|OG)(?: - Wohnheim)?)$', re.I)


def match_address(address, bezirk, title=None):
    """Match one street in the advertised postcode. Never infer a missing number."""
    if address is None:
        address = ''
    if not isinstance(address, str) or len(address) > 250:
        return None
    text = _clean(address)
    codes = re.findall(r'\b[0-9]{4}\b', text)
    code = str(bezirk or (codes[0] if codes else ''))
    if not re.fullmatch(r'1(?:0[1-9]|1[0-9]|2[0-3])0', code) or any(c != code for c in codes):
        return None
    # Willhaben can append the full district label to a property address.
    district = f'{code} Wien, {int(code[1:3])}. Bezirk, {ViennaDistrictHelper.get_district_name(code)}'
    if text == district or text.endswith(' ' + district):
        text = text[:-len(district)]
    line = re.sub(rf'\b{code}\b(?: Wien\b)?', '', text, flags=re.I).strip(' ,')
    headline = _headline(title, code)
    if not line:
        if not headline or not headline[2]:
            return None
        line = headline[0]
    while unit := _UNIT.search(line):
        line = line[:unit.start()]
    match = re.fullmatch(r'([^,;/]+?) ([0-9]+(?: ?[a-z])?(?: ?- ?[0-9]+(?: ?[a-z])?)?)', line, re.I)
    key = _street_key(match[1] if match else line)
    if not key:
        return None
    streets = load_address_index().streets
    houses = streets.get(code + key)
    if not houses:
        return None
    number = match[2].lower().replace(' ', '') if match else ''
    if headline:
        candidate = _street_key(headline[0])
        if streets.get(code + candidate) is houses:
            number = headline[1] if not number or number == headline[1] else ''
        elif not candidate or _known_street(candidate) or re.search(r'(?:gasse|strasse|weg|platz|allee|ring|zeile)$', candidate):
            number = ''
    if number and number in houses:
        return 'exact', houses[number]
    # Two distinct entrances can narrow a long street, never verify one door.
    if '-' in number:
        first, last = number.split('-')
        if first in houses and last in houses:
            return 'street', [(a + b) / 2 for a, b in zip(houses[first], houses[last])]
    return 'street', houses['']
