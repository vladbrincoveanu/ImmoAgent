"""Deposit and Investitionsablöse from a housing provider's own page."""
import re
from typing import Dict, Optional

from bs4 import BeautifulSoup

_MONEY = r'\d{1,3}(?:\.\d{3})*(?:,(?:\d{2}|-))?'
_VALUE = (rf'\s*:?\s*(?:(?P<none>keine)\b(?!\s+angabe)|€\s*(?P<before>{_MONEY})(?![\d.,])|(?P<after>{_MONEY})\s*€'
          r'|(?P<months>\d{1,2})\s*(?:bruttomonatsmieten?|bmm)\b)')
_DEPOSIT = re.compile(r'\bkaution' + _VALUE, re.I)
_IMPROVEMENTS = re.compile(r'\binvestitionsabl(?:ö|oe)se' + _VALUE, re.I)


def _amount(text: str) -> float:
    return float(text.replace('.', '').replace(',-', '').replace(',', '.'))


def _only(pattern, text):
    """A project page can list several flats. Conflicting amounts belong to none of them."""
    found = {('months', int(m['months'])) if m['months'] else ('eur', 0.0 if m['none'] else _amount(m['before'] or m['after']))
             for m in pattern.finditer(text)}
    return found.pop() if len(found) == 1 else (None, None)


def upfront_costs(html: str, rent) -> Optional[Dict]:
    """None unless the page shows this flat's exact rent. A missing amount stays None, never zero."""
    if type(rent) not in (int, float) or not rent > 0:
        return None
    soup = BeautifulSoup(html, 'html.parser')
    for hidden in soup(['script', 'style', 'template']):
        hidden.decompose()
    text = re.sub(r'\s+', ' ', soup.get_text(' ').replace('\u00ad', ''))
    advertised = f'{rent:,.2f}'.translate(str.maketrans(',.', '.,'))
    if not re.search(rf'(?<![\d.,]){re.escape(advertised)}(?!\d)', text):
        return None
    unit, deposit = _only(_DEPOSIT, text)
    kind, improvements = _only(_IMPROVEMENTS, text)
    return {
        'deposit_eur': deposit if unit == 'eur' else None,
        'deposit_months': deposit if unit == 'months' else None,
        'abloese_eur': improvements if kind == 'eur' else None,
    }
