"""The analyzer fills the fields a listing description states."""

import pytest

from Project.Application.analyzer import StructuredAnalyzer

EMPTY = dict.fromkeys(['year_built', 'floor', 'condition', 'heating', 'parking',
                       'monatsrate', 'own_funds', 'betriebskosten', 'interest_rate'])


@pytest.mark.parametrize("description, expected", [
    ("Schöne 3-Zimmer-Wohnung im Herzen von Wien. Baujahr 1995, 3. Stock, komplett renoviert, "
     "Fernwärme, Tiefgarage vorhanden. Eigenkapital: €90,000, Betriebskosten: €180/Monat",
     dict(year_built=1995, floor="3. Stock", condition="renoviert", heating="Fernwärme",
          parking="Tiefgarage", own_funds=90000, betriebskosten=180)),
    ("Moderne 3-Zimmer-Wohnung im 2. Bezirk. Baujahr 2010, 2. Stock, saniert, Fußbodenheizung, "
     "Stellplatz verfügbar. Eigenkapital: €80,000, Betriebskosten: €200/Monat",
     dict(year_built=2010, floor="2. Stock", condition="saniert", heating="Fußbodenheizung",
          parking="Stellplatz", own_funds=80000, betriebskosten=200)),
])
def test_null_values_validation(description, expected):
    result = StructuredAnalyzer().analyze_listing({**EMPTY, "description": description})

    assert {key: result[key] for key in expected} == expected
