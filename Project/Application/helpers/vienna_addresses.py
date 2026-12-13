"""Offline lookups of advertised Vienna addresses. See scripts/build_vienna_addresses.py."""
import gzip
import hashlib
import json
import logging
import re
import time
import zlib
from functools import lru_cache
from pathlib import Path
from typing import NamedTuple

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
    return AddressIndex(json.loads(payload), bounds)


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
    return re.sub(r'[\s.\-]', '', re.sub(r'str\.$', 'strasse', street))


def _headline_number(title, code, street_key, number):
    # A project headline can disclose the number on a street-only ad. Only
    # consider an address at the start, never distances or an agent's prose.
    if not isinstance(title, str):
        return number
    text = title[:300].casefold().replace('–', '-').replace('—', '-')
    leading = re.match(
        r'^[\s"„“]*(?:(?:neubau|wohnoase) )?([a-zäöü. -]+?) ([0-9]+[a-z]?(?:-[0-9]+[a-z]?)?)'
        r'(?=$|["“”|]| \|| - [^0-9]|, [0-9]{4} wien)', text)
    if not leading:
        return number
    candidate = _street_key(leading[1])
    if any(c != code for c in re.findall(r'\b([0-9]{4})\s+wien\b', text)):
        return ''
    if candidate == street_key:
        return leading[2] if not number or leading[2] == number else ''
    if re.search(r'(?:gasse|strasse|weg|platz|allee|ring|zeile)$', candidate):
        return ''
    return number


def match_address(address, bezirk, title=None):
    """Match one street in the advertised postcode. Never infer a missing number."""
    if not isinstance(address, str) or not address or len(address) > 250:
        return None
    address = address.casefold().replace('–', '-').replace('—', '-')
    codes = re.findall(r'\b[0-9]{4}\b', address)
    code = str(bezirk or (codes[0] if codes else ''))
    if not re.fullmatch(r'1(?:0[1-9]|1[0-9]|2[0-3])0', code) or any(c != code for c in codes):
        return None
    line = re.sub(rf'\b{code}\b(?:\s+wien\b)?', '', address).strip(' ,\t\n\r\xa0')
    # A slash suffix identifies a staircase or flat, never part of our lookup.
    match = re.fullmatch(r'([^,;/]+?)\s+([0-9]+[a-z]?(?:\s*-\s*[0-9]+[a-z]?)?)(?:/[0-9a-z/-]+)?', line)
    street = match[1] if match else line
    key = _street_key(street)
    houses = load_address_index().streets.get(code + key)
    if not houses:
        return None
    number = re.sub(r'\s', '', match[2]) if match else ''
    number = _headline_number(title, code, key, number)
    if number and number in houses:
        return 'exact', houses[number]
    return 'street', houses['']
