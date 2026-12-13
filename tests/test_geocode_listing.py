import sys
import os
from unittest.mock import patch

sys.path.insert(0, os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), 'Project'))

from Application.helpers.geocoding import geocode_listing


def test_advertised_entrance_geocodes_locally_even_without_separate_postcode():
    with patch('requests.sessions.Session.request') as fetch:
        result = geocode_listing({'address': 'Schottengasse 1, 1010 Wien'})
        fetch.assert_not_called()
    assert result['coordinate_source'] == 'exact'
    assert result['coordinates'] == {'lat': 48.21225, 'lon': 16.363872}


def test_publisher_and_landmark_pins_are_always_approximate():
    for source in ('landmark', 'publisher'):
        listing = {'coordinate_source': source, 'coordinates': {'lat': 48.2, 'lon': 16.34}}
        assert geocode_listing(listing)['coordinate_source'] == source
        listing['coordinates']['lat'] = float('nan')
        assert geocode_listing(listing)['coordinates'] is None


def test_title_alone_cannot_locate_the_property():
    result = geocode_listing({'title': 'Wohnung nahe Kettenbrückengasse U-Bahn'})
    assert result['coordinate_source'] == 'none'


def test_nearby_station_requires_a_matching_district_and_stays_approximate():
    title = 'Wohnung nahe Kettenbrückengasse U-Bahn'
    with patch('requests.sessions.Session.request') as fetch:
        result = geocode_listing(dict(title=title, bezirk='1050'))
        assert result['coordinate_source'] == 'landmark'
        assert result['landmark_hint'] == 'Kettenbrückengasse U-Bahn'
        assert result['coordinate_precision_m'] == 200
        assert result['coordinate_precision_basis'] == 'source_estimate'
        assert geocode_listing(dict(title=title, bezirk='1220'))['coordinate_source'] == 'none'
        assert geocode_listing(dict(title=title, bezirk='1050', coordinate_source='publisher',
                                    coordinates={'lat': 48.2, 'lon': 16.34}))['coordinate_source'] == 'publisher'
        fetch.assert_not_called()


def test_rejected_publisher_pin_is_reported_without_disclosing_coordinates(caplog):
    row = geocode_listing(dict(bezirk='1010', coordinate_source='publisher',
                               coordinates={'lat': 48.44444, 'lon': 16.45454}))
    assert row['coordinate_source'] == 'none'
    assert 'publisher' in caplog.text
    assert '48.44444' not in caplog.text and '16.45454' not in caplog.text
