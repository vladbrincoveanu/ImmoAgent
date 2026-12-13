import gzip
import sys
import os
from unittest.mock import patch

import pytest

sys.path.insert(0, os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), 'Project'))

from Application.helpers import vienna_addresses
from Application.helpers.geocoding import geocode_listing


def test_missing_corrupt_or_partial_index_aborts_import_and_can_be_repaired(tmp_path, monkeypatch):
    from Application.main import save_listings_to_mongodb

    original = vienna_addresses.INDEX
    snapshot = tmp_path / original.name
    monkeypatch.setattr(vienna_addresses, 'INDEX', snapshot)
    vienna_addresses.load_address_index.cache_clear()
    try:
        with patch('Application.main.pymongo.MongoClient') as client:
            for content in [None, b'not-gzip', original.read_bytes()[:-10], gzip.compress(b'{}')]:
                if content is not None:
                    snapshot.write_bytes(content)
                with pytest.raises(RuntimeError, match='Vienna address index'):
                    save_listings_to_mongodb([object()])
            client.assert_not_called()
        snapshot.write_bytes(original.read_bytes())
        assert geocode_listing({'address': 'Schottengasse 1, 1010 Wien'})['coordinate_source'] == 'exact'
    finally:
        vienna_addresses.load_address_index.cache_clear()


@pytest.mark.parametrize('lat, lon', [(48.1, 16.3), (48.34, 16.4), (48.2, 16.14), (48.21, 16.61)])
def test_approximate_publisher_pin_at_register_edge_takes_priority_over_station(lat, lon):
    coordinates = {'lat': lat, 'lon': lon}
    row = geocode_listing(dict(title='Wohnung nahe Kettenbrückengasse U-Bahn', bezirk='1050',
                               coordinate_source='publisher', coordinates=coordinates))
    assert row['coordinate_source'] == 'publisher'
    assert row['coordinates'] == coordinates
    assert row['coordinate_precision_m'] is None
    assert row['landmark_hint'] is None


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
        assert geocode_listing(dict(title=title, bezirk='1040'))['coordinates'] == result['coordinates']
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
