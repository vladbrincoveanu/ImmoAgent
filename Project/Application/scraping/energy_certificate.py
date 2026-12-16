"""Read the advertised heating-demand (HWB) class separately from fGEE and EEB."""
import re
from typing import NamedTuple, Optional

from bs4 import BeautifulSoup


class Certificate(NamedTuple):
    energy_class: Optional[str]
    hwb_value: Optional[float]
    fgee_value: Optional[float]


def _number(values, limit):
    normalized = {str(value).strip().replace(',', '.') for value in values}
    if not all(re.fullmatch(r'[0-9]+(?:\.[0-9]+)?', value) for value in normalized):
        return None
    numbers = {float(value) for value in normalized}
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
            match = re.fullmatch(label + r'(?:\s*:\s*|\s+)(\S+)', text, re.IGNORECASE)
            if match:
                fields[key].append(match.group(1))

    # Older templates have labelled numeric values but no dedicated certificate
    # rows. Keep those values for scoring without inferring an HWB class.
    numeric_labels = {
        'ENERGY_HWB': r'(?:HWB(?:\s*\(kWh/m[²2]/Jahr\))?|Heizwärmebedarf|Heating demand)',
        'ENERGY_FGEE': r'(?:fGEE|Gesamtenergieeffizienzfaktor|Overall energy efficiency factor)',
    }
    for key, label in numeric_labels.items():
        if not fields[key]:
            pattern = re.compile(label + r'[\s:]+(\d+(?:[.,]\d+)?)(?:\s*kWh(?:/(?:qm|m[²2])/(?:a|Jahr))?)?', re.I)
            for text in soup.find_all(string=re.compile(r'^\s*' + label, re.I)):
                match = pattern.fullmatch(text.strip())
                if match:
                    fields[key].append(match.group(1))

    hwb = _number(fields['ENERGY_HWB'], 1000)
    fgee = _number(fields['ENERGY_FGEE'], 10)
    grades = {str(value).strip().upper() for value in fields['ENERGY_HWB_CLASS']}
    grade = grades.pop() if len(grades) == 1 else ''
    if not re.fullmatch(r'A\+{0,2}|[B-G]', grade) or (fields['ENERGY_HWB'] and hwb is None):
        return Certificate(None, hwb, fgee)
    return Certificate(grade, hwb, fgee)
