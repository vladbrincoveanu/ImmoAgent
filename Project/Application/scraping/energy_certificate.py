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


# FindMyHome writes "Klasse für Heizwärmebdarf" behind the figure.
_ENERGY_FIGURE = re.compile(
    r'\b(Klasse\s+(?:für\s+)?(?:Heizwärmebe?darf|HWB|fGEE|Gesamtenergieeffizienz[\w-]*)|Energie(?:effizienz)?klasse|HWB|\w*(?:bedarf|verbrauch)'
    r'|Warmwasser\w*|Gesamtenergieeffizienz[\w-]*'
    r'|(?:fGEE|EEB|HEB|KEB|PEB|WWWB|HHSB)(?![a-zäöüß]))',
    re.I)
_ANNUAL_UNIT = r'kWh\s*/\s*\(?(?:m\s*[²2]|qm)\s*(?:[/.·]|pro\b|im\b)?\s*(?:a|Jahr)\b\)?'
# Match the entire field up to the next certificate label. Never take the numeric prefix of a price or range.
_CERTIFICATE_HWB = re.compile(
    r'\s*(?:in\s*' + _ANNUAL_UNIT + r')?\s*:\s*(\d+(?:[.,]\d+)?)(?:\s*' + _ANNUAL_UNIT + r')?\s*[;,.]?\s*', re.I)
# Optional "Ref,SK", unit, class letter and verb between the label and the figure. "1.200" and "1 200"
# could be thousands. A price, area or room count is not an HWB.
_NOT_SALE_FACT = r'(?!\s*(?:[.,]\s*[-–—]|€|EUR|%|m\s*[²2]|qm|k?Wh|Prozent|Zimmer|Räume|\w*Minuten))'
_DESCRIBED_HWB = re.compile(
    r'(?:[\s-]*Wert)?\)?(?:[\s_,-]*(?:Ref|SK|RK)\b\.?)*(\s*(?:in\s*)?[(\[]?' + _ANNUAL_UNIT + r'[)\]]?)?'
    r'(?:[\s:(-]*(?:Klasse[\s:]*)?[A-G]\+{0,2}(?:\s*[,;:/()-]|\s+))?'
    r'\s*(?:[:=]|(?:beträgt|lautet|liegt\s+bei|ist|von)\b)?\s*'
    r'(?!\d\.\d{3}(?!\d)|\d{1,3}\s\d{3}(?!\d))(\d+(?:[.,]\d+)?)(?![.,\'’]?\d)(\s*' + _ANNUAL_UNIT + r')?'
    + _NOT_SALE_FACT, re.I)
# A figure in the same clause that is not a plain reading, unless a class letter comes first.
_UNCLEAR_FIGURE = re.compile(r'(?:\b(?i:ca|max|min|mind)\.|(?!\b[A-G]\b)[^\d.,;])*\d')
# A new sentence may still be a second unit's reading, e.g. "Top 2: 50".
_CLAUSE_END = re.compile(r'(?:(?<!\b\d)(?<!\b\d\d)\.|[!?])(?=\s+(?!(?:Top|Tür|Haus|Stiege|Block|Bauteil)\b)[A-ZÄÖÜ])')
# Prices, dates, years, and numbers that only name or count something.
_OTHER_FACT = re.compile(
    r'(?:€|EUR\b)\s*\d[\d.,]*|(?<![\d.,])\d[\d.,]*[\s-]*(?:€|EUR\b)|\b\d{1,2}\.\d{1,2}\.\d{2,4}\b|\b(?:1[5-9]|20)\d\d\b'
    r'|\b(?:Top|Tür|Stiege|Haus|Block|Bauteil|Nr|Stock|Stockwerk|Etage|Zimmer|Räume|Bäder|Badezimmer|WCs?|Balkone?'
    r'|Terrassen?|Stellplätze|Kaufpreis|Preis)\b\.?[\s:]*\d+(?:[.,]\d+)*', re.I)
# Range endpoints and other units' readings stay ambiguous even when followed by prose.
_SECOND_READING = re.compile(
    r'[\s,;).]*(?:\([^()]*\)\s*)?(?:[-–—−/…]|bis|oder|beziehungsweise|bzw\.?|\.{3}'
    r'|(?:Top|Tür|Haus|Stiege|Block|Bauteil)\s*\d+\s*:)\s*(?:(?:bis|ca|max|zu)\.?\s*){0,2}'
    r'\d+(?:[.,]\d+)*(?![.,]?\d)' + _NOT_SALE_FACT, re.I)
# A number with no noun or other unit after it may be another home's HWB.
_BARE_FIGURE = re.compile(
    r'(?<![\d.,])\d+(?:[.,]\d+)*(?![.,]?\d)(?!\s*%|[-.]?\s*(?!(?:im|in|bei|für|nach|mit|am|ab|vor|kWh|Haus|Top|Altbau|Neubau)\b)[^\W\d_])', re.I)


def _hwb_fields(text: str):
    parts = _ENERGY_FIGURE.split(text)
    for label, rest in zip(parts[1::2], parts[2::2]):
        if label.lower() in ('hwb', 'heizwärmebedarf'):
            yield rest


def certificate_hwb_values(text: str) -> list[str]:
    """FindMyHome can put several labelled values in one certificate block."""
    return [match[1] for field in _hwb_fields(text) if (match := _CERTIFICATE_HWB.fullmatch(field))]


def described_hwb(description: str) -> Optional[float]:
    """Read one labelled annual HWB from ad text. Ranges and differing readings stay unknown."""
    readings, has_unit = [], False
    for rest in _hwb_fields(description):
        reading = _DESCRIBED_HWB.match(rest)
        units = sum(map(bool, reading.group(1, 3))) if reading else 0
        # A further or unread figure per m² belongs to a range or to another home.
        if len(re.findall(r'kWh\s*/\s*\(?(?:m|qm)', rest, re.I)) != units:
            return None
        if reading:
            clause = _CLAUSE_END.split(rest[reading.end():], maxsplit=1)[0]
            if _SECOND_READING.match(clause) or _BARE_FIGURE.search(_OTHER_FACT.sub(' ', clause)):
                return None
            readings.append(reading[2])
            has_unit |= units > 0
        elif _UNCLEAR_FIGURE.match(rest):
            return None
    return _number(readings, 1000) if has_unit else None
