import os
import sys

import pytest

sys.path.insert(0, os.path.join(os.path.dirname(__file__), '..', 'Project'))
from Application.helpers.geocoding import geocode_listing


@pytest.mark.parametrize('address, tier, estimate', [
    ('Schottengasse 1', 'exact', 10),
    ('Schottengasse', 'street', None),
    ('1010 Wien', 'none', None),
])
def test_location_tier_is_not_a_measured_accuracy_radius(address, tier, estimate):
    result = geocode_listing(dict(address=address, bezirk='1010', coordinate_precision_m=200))
    assert result['coordinate_source'] == tier
    assert result['coordinate_precision_m'] == estimate
    assert result['coordinate_precision_basis'] == ('source_estimate' if estimate else None)
