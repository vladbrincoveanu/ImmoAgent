"""Use disclosed unit sizes without changing the observation used for ad identity."""
import json
import re
from pathlib import Path

DATA = Path(__file__).resolve().parents[3] / 'dashboard/data'
RULES = json.loads((DATA / 'living-area-rules.json').read_text(encoding='utf-8'))
LABELS = {key: re.compile(RULES[key], re.I) for key in ('living', 'weighted', 'outside', 'open', 'loggia')}
MEASUREMENTS = re.compile(RULES['measurement'].replace('LABEL', '|'.join(RULES[key] for key in ('living', 'weighted', 'outside')))
                          .replace('AMOUNT', RULES['amount']), re.I)
VERIFIED = json.loads((DATA / 'verified-living-areas.json').read_text(encoding='utf-8'))


def _measurements(text):
    # Scan all labels together so adjacent fields cannot reuse each other's number.
    values = {key: set() for key in LABELS}
    for m in MEASUREMENTS.finditer(text):
        for key, pattern in LABELS.items():
            if pattern.fullmatch(m[1] or m[4]):
                values[key].add(float((m[2] or m[3]).replace(',', '.')))
    return values


def _attribute(attrs, name):
    values = attrs.get(name) or []
    if len(values) == 1 and re.fullmatch(r'[0-9]{1,4}(?:[.,][0-9]{1,2})?', str(values[0])):
        return float(str(values[0]).replace(',', '.'))


def disclosed_area(raw, text, *, usable=None, free=None):
    """Corroborate a smaller, separately reported figure. Never subtract an estimated balcony."""
    if not isinstance(raw, (int, float)) or not raw:
        return None
    text = text.replace('\xa0', ' ')
    fields = _measurements(text)
    # "Wohnungen von 37 bis 100 m²" gives the sizes of a project.
    ends = {float(end.replace(',', '.')) for pair in re.findall(RULES['range'], text, re.I) for end in pair}
    sizes = fields['living']
    if sizes & ends:
        return None
    if usable and usable < raw:
        sizes.add(usable)
    if len(sizes) != 1:
        return None
    living = sizes.pop()
    if not 0 < living < raw:
        return None
    weighted = fields['weighted']
    if weighted:
        return living if weighted == {raw} else None
    outside = fields['outside']
    if isinstance(free, (int, float)) and free > 0:
        outside.add(free)
    sums = [extra * share for extra in outside for share in RULES['shares']] if len(outside) == 1 else []
    if len(fields['loggia']) == 1:
        # A loggia counts in full, alone or with a share of one balcony or terrace.
        loggia, = fields['loggia']
        sums += [loggia] + [loggia + extra * share for extra in fields['open'] for share in RULES['shares']]
    # Publishers round the combined figure to hundredths of a square metre.
    return living if any(abs(raw - living - extra) <= RULES['rounding_m2'] for extra in sums) else None


def willhaben_area(raw, text, attrs):
    """Keep only the confirmed pair from Willhaben's scoped detail fields."""
    living = disclosed_area(raw, text, usable=_attribute(attrs, 'ESTATE_SIZE/USEABLE_AREA'),
                            free=_attribute(attrs, 'FREE_AREA/FREE_AREA_AREA'))
    if living:
        return {'weighted_m2': raw, 'living_m2': living}


def living_area(row):
    raw = row.get('area_m2')
    if row.get('is_genossenschaft') or row.get('coop_kind') == 'private_transfer':
        return None
    for area in VERIFIED:
        if raw == area['weighted_m2'] and (
                row.get('property_id') == area['property_id'] or row.get('url') in area['urls']):
            return area['living_m2']
    evidence = row.get('purchase_area')
    if isinstance(evidence, dict) and raw == evidence.get('weighted_m2'):
        return evidence.get('living_m2')
    text = ' | '.join(v for v in (row.get('title'), row.get('description'), row.get('purchase_description'))
                      if isinstance(v, str))
    return disclosed_area(raw, text, free=row.get('free_area_m2'))
