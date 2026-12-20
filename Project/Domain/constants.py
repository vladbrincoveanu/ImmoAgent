"""
Shared constants used across listing validation and filtering.
"""

import json
from pathlib import Path

RENTAL_KEYWORDS = [
    'unbefristet vermietet', 'unbefristet vermietete', 'unbefristet zum', 'unbefristet an',
    'vermietet', 'vermietete', 'vermietung', 'vermietungs', 'vermietbar',
    'bereits vermietet', 'aktuell vermietet', 'ist vermietet', 'wird vermietet',
    'miete', 'mieter', 'mietzins', 'mietvertrag', 'mietobjekt', 'mietwohnung',
    'mieteinnahmen', 'mietertrag', 'mietrendite',
    'rented', 'rental', 'tenant', 'tenancy', 'lease', 'leasing',
    'kat.a mietzins', 'kategorie a mietzins', 'kategorie-a mietzins',
    'mietzins kat.a', 'mietzins kategorie a', 'mietzins kategorie-a',
    'zum mietzins', 'an mietzins', 'mit mietzins', 'bei mietzins',
    'unbefristet', 'befristet', 'mietdauer', 'mietzeitraum'
]

# Search and report comparisons must reject the same enquiry markers.
PRICE_ON_REQUEST_PATTERNS = json.loads(
    (Path(__file__).resolve().parents[2] / 'dashboard/data/price-on-request.json').read_text(encoding='utf-8')
)
