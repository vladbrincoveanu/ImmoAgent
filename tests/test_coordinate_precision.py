import os
import sys

import pytest

sys.path.insert(0, os.path.join(os.path.dirname(__file__), '..', 'Project'))
from Application.helpers.geocoding import geocode_listing


@pytest.mark.parametrize('address, tier', [
    ('Schottengasse 1', 'exact'),
    ('Schottengasse', 'street'),
    ('1010 Wien', 'none'),
])
def test_location_tier_is_not_a_measured_accuracy_radius(address, tier):
    result = geocode_listing(dict(address=address, bezirk='1010', coordinate_precision_m=10))
    assert result['coordinate_source'] == tier
    assert result['coordinate_precision_m'] is None
