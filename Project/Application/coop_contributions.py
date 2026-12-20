"""Low-confidence fallback for rentals without a contribution disclosure."""
from dataclasses import dataclass
from datetime import date, timedelta
import math
import re
from statistics import median

from Domain.listing import ComparableContribution


@dataclass(frozen=True)
class Reference:
    provider: str
    postcode: str
    address: str
    rooms: float
    area: float
    rent: float
    contribution: float


# Midpoints of published bands, dated to the start of the observation quarter.
# These are comparison inputs only. Never copy them into the advertised inventory.
_PUBLISHED = (
    # https://www.genoscout.at/wohnanlagen-wien/thayagasse-1a-1210-wien
    # Q4 2026, 80–90 m², €1,200–1,300 rent, €4,000–5,000 contribution
    (date(2026, 10, 1), Reference('sozialbau', '1210', 'Thayagasse 1A', 3, 85, 1250, 4500)),
    # https://www.genoscout.at/wohnanlagen-wien/ferdinand-platzer-gasse-5-1210-wien
    # Q3 2026, 60–70 m², €900–1,000 rent, €4,000–5,000 contribution
    (date(2026, 7, 1), Reference('sozialbau', '1210', 'Ferdinand-Platzer-Gasse 5', 3, 65, 950, 4500)),
)

# Only unambiguous brands in the apartment's own text, never page navigation.
_BRAND = re.compile(r'\b(sozialbau|gesiba|arwag|bwsg|familienwohnbau|övw|oevw|ösw|heimbau|siedlungsunion)\b', re.I)


def provider_name(text):
    if not isinstance(text, str) or re.search(r'\b(?:kein\w*|nicht|ohne)\s+' + _BRAND.pattern, text, re.I):
        return None
    names = {name.lower().replace('oevw', 'övw') for name in _BRAND.findall(text)}
    return names.pop() if len(names) == 1 else None


def _number(value, *, allow_zero=False):
    return type(value) in (float, int) and math.isfinite(value) and (value >= 0 if allow_zero else value > 0)


def _building(address):
    # Ignore stairs, apartment numbers and punctuation. A postcode alone
    # cannot establish that two listings come from different buildings.
    if not isinstance(address, str):
        return None
    line = re.sub(r'^1\d{3} +wien[, ]+', '', address.casefold().strip())
    street = re.match(r'^([^\d,]+)\s*(\d+)', line)
    return re.sub(r'\W', '', street[1]) + street[2] if street else None


def provider_references(rows):
    """Only direct rental inventory with a disclosed capital field can teach the fallback."""
    result = []
    for row in rows:
        if (row.get('coop_source') != 'bautraeger_direct' or row.get('buyable') is not False
                or row.get('coop_kind') != 'mygewo' or row.get('listing_status') == 'taken'
                or row.get('url_is_valid') is False or row.get('availability_result') in ('reserved', 'removed', 'sold')
                or any(row.get(k) is not None for k in ('contribution_estimate_eur', 'original_contribution_eur',
                                                       'comparable_contribution'))):
            continue
        provider = provider_name(row.get('bautraeger'))
        # A comparable with an explicit zero contradicts a positive estimate.
        if (provider and _building(row.get('address')) and _number(row.get('own_funds'), allow_zero=True)
                and all(_number(row.get(k)) for k in ('rooms', 'area_m2', 'price_total')) and row['area_m2'] >= 15):
            result.append(Reference(provider, row.get('bezirk'), row['address'], row['rooms'],
                                    row['area_m2'], row['price_total'], row['own_funds']))
    return result


def estimate_contribution(references, provider, postcode, rooms, area, rent, *, exclude):
    if (not provider or not isinstance(postcode, str) or not re.fullmatch(r'1(?:0[1-9]|1\d|2[0-3])0', postcode)
            or not all(map(_number, (rooms, area, rent))) or area < 15):
        return None
    today = date.today()
    published = [r for observed, r in _PUBLISHED if timedelta(0) <= today - observed <= timedelta(days=365)]
    buildings = {}
    target = {_building(address) for address in exclude}
    for ref in [*published, *references]:
        if (ref.provider, ref.postcode, ref.rooms) != (provider, postcode, rooms):
            continue
        # A close match in either area or rent, with neither far from the target.
        differences = (abs(ref.area - area) / area, abs(ref.rent - rent) / rent)
        if min(differences) > .15 or max(differences) > .35:
            continue
        key = _building(ref.address)
        if key and key not in target:
            buildings.setdefault(key, set()).add(ref.contribution)
    if len(buildings) < 2:
        return None
    amounts = set.union(*buildings.values())
    if max(amounts) > min(amounts) * 1.25:
        return None
    # One vote per building, rounded to avoid implying precision.
    midpoint = median(median(values) for values in buildings.values())
    rounded = int((midpoint + 250) // 500) * 500
    return ComparableContribution(rounded, len(buildings)) if rounded else None
