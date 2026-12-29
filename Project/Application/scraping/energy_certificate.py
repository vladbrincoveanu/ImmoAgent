"""Read the advertised heating-demand (HWB) class separately from fGEE and EEB."""
import re
from typing import NamedTuple, Optional

from bs4 import BeautifulSoup


# Match individual sales only. The legacy inventory also contains rental and
# search URLs with the same source tag. Python and MongoDB apply their own
# full-string matching to the same unanchored path patterns.
PURCHASE_DETAIL = {
    'willhaben': (r'https://www\.willhaben\.at/iad/immobilien/d/eigentumswohnung/wien/'
                  r'[\w-]+/[\w-]+-([0-9]+)/?'),
    'immo_kurier': r'https://www\.dibeo\.at/expose/(?:(?:[\w-]+/){5})?([0-9]+)(?:/[\w-]+)?/?',
    'derstandard': r'https://immobilien\.derstandard\.at/detail/([0-9]+)/?',
}


class Certificate(NamedTuple):
    energy_class: Optional[str]
    hwb_value: Optional[float]
    fgee_value: Optional[float]


_HWB_UNIT = r'(?:\s*kWh(?:/(?:qm|m[²2])/(?:a|Jahr))?)?'


def _number(values, limit, unit=''):
    numbers = set()
    for value in values:
        match = re.fullmatch(r'([0-9]+(?:[.,][0-9]+)?)' + unit, str(value).strip(), re.I)
        if not match:
            return None
        numbers.add(float(match.group(1).replace(',', '.')))
    if len(numbers) == 1:
        number = numbers.pop()
        if 0 < number <= limit:
            return number
    return None


def advertised_energy(soup: BeautifulSoup, advert: Optional[dict] = None) -> Certificate:
    """Collect matching labels only. Conflicting HWB evidence leaves the class unknown."""
    fields = {'ENERGY_HWB_CLASS': [], 'ENERGY_HWB': [], 'ENERGY_FGEE': []}
    attributes = (advert or {}).get('attributes')
    items = attributes.get('attribute') if isinstance(attributes, dict) else None
    for item in items if isinstance(items, list) else []:
        if isinstance(item, dict) and isinstance(item.get('name'), str) and item['name'] in fields:
            values = item.get('values')
            if isinstance(values, list):
                fields[item['name']].extend(values)

    # Dibeo labels live inside the row. Willhaben renders the value next to the label.
    labels = {
        'ENERGY_HWB_CLASS': r'HWB[\s-]*(?:Energie)?klasse',
        'ENERGY_HWB': r'HWB(?:[\s-]*Wert|\s*\(kWh/m[²2]/Jahr\))',
        'ENERGY_FGEE': r'fGEE(?:[\s-]*Wert)?',
    }
    for node in soup.select('.attribute-value.heating-row, [data-testid^="energy-pass-attribute-label-"]'):
        row = node.parent if node.has_attr('data-testid') else node
        text = row.get_text(' ', strip=True)
        for key, label in labels.items():
            unit = _HWB_UNIT if key == 'ENERGY_HWB' else ''
            match = re.fullmatch(label + r'(?:\s*:\s*|\s+)(\S+' + unit + ')', text, re.IGNORECASE)
            if match:
                fields[key].append(match.group(1))

    # DerStandard publishes the letter in its own row alongside the fGEE badge.
    for row in soup.select('.sc-metadata-item'):
        label = row.select_one('.sc-metadata-label')
        value = row.select_one('.sc-metadata-value')
        if not label or not value:
            continue
        name = label.get_text(strip=True)
        text = value.get_text(strip=True)
        if name == 'Heizwärmebedarf (HWB) Klasse':
            fields['ENERGY_HWB_CLASS'].append(re.sub(r'^Energieklasse\s+', '', text, flags=re.I))
        elif name == 'Heizwärmebedarf (HWB) kWh/m2 im Jahr':
            fields['ENERGY_HWB'].append(text)

    # Older templates have labelled numeric values but no dedicated certificate
    # rows. Keep those values for scoring without inferring an HWB class.
    numeric_labels = {
        'ENERGY_HWB': r'(?:HWB(?:\s*\(kWh/m[²2]/Jahr\))?|Heizwärmebedarf|Heating demand)',
        'ENERGY_FGEE': r'(?:fGEE|Gesamtenergieeffizienzfaktor|Overall energy efficiency factor)',
    }
    for key, label in numeric_labels.items():
        if not fields[key]:
            unit = _HWB_UNIT if key == 'ENERGY_HWB' else ''
            pattern = re.compile(label + r'[\s:]+(\d+(?:[.,]\d+)?)' + unit, re.I)
            for text in soup.find_all(string=re.compile(r'^\s*' + label, re.I)):
                match = pattern.fullmatch(text.strip())
                if match:
                    fields[key].append(match.group(1))

    return verified_certificate(fields['ENERGY_HWB_CLASS'], fields['ENERGY_HWB'], fields['ENERGY_FGEE'])


def verified_certificate(grades, hwb_values, fgee_values) -> Certificate:
    """Keep labelled heat-demand grades distinct from overall efficiency grades."""
    hwb = _number(hwb_values, 1000, _HWB_UNIT)
    fgee = _number(fgee_values, 10)
    grades = {str(value).strip().upper() for value in grades}
    grade = grades.pop() if len(grades) == 1 else ''
    # OIB Richtlinie 6 §6 (2019) tops out at A++. Never truncate a different
    # scale or resolve contradictory readings in favour of a better class.
    if not re.fullmatch(r'A\+{0,2}|[B-G]', grade) or (hwb_values and hwb is None):
        return Certificate(None, hwb, fgee)
    return Certificate(grade, hwb, fgee)


_ENERGY_FIGURE = re.compile(
    r'\b(HWB|\w*(?:bedarf|verbrauch)|(?:fGEE|EEB|HEB|KEB|PEB|WWWB|HHSB)(?![a-zäöüß]))', re.I)
_ANNUAL_UNIT = r'kWh\s*/\s*\(?(?:m\s*[²2]|qm)\s*(?:[/.·]|pro\b|im\b)?\s*(?:a|Jahr)\b\)?'
# Signs and words that turn a figure into a limit or an estimate.
_LIMIT = r'(?:[\s:<>≤≥~≈-]|[–—−]|(?:ca|circa|zirka|rund|etwa|max|maximal|höchstens|min|mind|mindestens|unter|über|ab|bis|zu)\b\.?)*'
# Text after a figure that makes it one end of a range or one of several values.
# A skipped note such as "(Haus A)" needs a letter. Blank brackets would otherwise match two ways and stall.
MORE_FIGURES = (r'(?:\s*' + _ANNUAL_UNIT + r')?(?:\(\s*[^\W\d][^()\d]{0,40}\)|[\s,;()])*(?:(?:[-–—−/&+…]|\.{3}|und\b|sowie\b)' + _LIMIT
                + r'\d|(?:bis|bzw|beziehungsweise|oder)\b)')
# "90.375" could be a thousands separator, so only a comma may carry three decimals.
_DESCRIBED_HWB = re.compile(
    r'(?:[\s-]*Wert)?\)?(\s*(?:in\s*)?[(\[]?' + _ANNUAL_UNIT + r'[)\]]?)?\s*:?\s*'
    r'(?!\d+\.\d{3}(?!\d))(\d+(?:[.,]\d+)?)(?![.,]?\d)(?!' + MORE_FIGURES + r')(\s*' + _ANNUAL_UNIT + ')?', re.I)
# A figure in the same clause that is not a plain reading, unless a class letter comes first.
_UNCLEAR_FIGURE = re.compile(r'(?:\b(?i:ca|max|min|mind)\.|(?!\b[A-G]\b)[^\d.,;])*\d')


def described_hwb(description: str) -> Optional[float]:
    """Read one labelled annual HWB from ad text. Ranges and differing readings stay unknown."""
    parts = _ENERGY_FIGURE.split(description)
    readings, has_unit = [], False
    for label, rest in zip(parts[1::2], parts[2::2]):  # Each text ends at the next energy label.
        if label.lower() not in ('hwb', 'heizwärmebedarf'):
            continue
        reading = _DESCRIBED_HWB.match(rest)
        units = sum(map(bool, reading.group(1, 3))) if reading else 0
        # A further or unread figure per m² belongs to a range or to another home.
        if len(re.findall(r'kWh\s*/\s*\(?(?:m|qm)', rest, re.I)) != units:
            return None
        if reading:
            readings.append(reading[2])
            has_unit |= units > 0
        elif _UNCLEAR_FIGURE.match(rest):
            return None
    return _number(readings, 1000) if has_unit else None
