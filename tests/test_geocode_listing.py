import gzip
import sys
import os
from unittest.mock import patch

import pytest

sys.path.insert(0, os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), 'Project'))

from Application.helpers import vienna_addresses
from Application.helpers.geocoding import geocode_listing


@pytest.fixture
def temporary_index(tmp_path, monkeypatch):
    original = vienna_addresses.INDEX
    snapshot = tmp_path / original.name
    monkeypatch.setattr(vienna_addresses, 'INDEX', snapshot)
    vienna_addresses.load_address_index.cache_clear()
    try:
        yield snapshot, original.read_bytes(), original.with_name('vienna-index.json').read_bytes()
    finally:
        vienna_addresses.load_address_index.cache_clear()


def test_index_retries_both_files_then_caches_the_verified_pair(temporary_index):
    snapshot, payload, manifest = temporary_index

    def restore(delay):
        if delay == 1:
            snapshot.with_name('vienna-index.json').write_bytes(manifest)
            snapshot.write_bytes(gzip.compress(b'{}'))
        else:
            snapshot.write_bytes(payload)

    with patch('time.sleep', side_effect=restore) as sleep:
        ad = {'address': 'Schottengasse 1, 1010 Wien'}
        assert geocode_listing(ad)['coordinate_source'] == 'exact'
        snapshot.unlink()
        assert geocode_listing(ad)['coordinate_source'] == 'exact'
        assert [c.args for c in sleep.call_args_list] == [(1,), (2,)]


def test_scheduled_jobs_stop_before_polling_if_the_manifest_stays_invalid(temporary_index):
    from Application.main import main
    from run_coop import run

    snapshot, payload, _ = temporary_index
    snapshot.write_bytes(payload)
    snapshot.with_name('vienna-index.json').write_text('{}')
    for start, next_step in [(main, 'Application.main.load_config'), (run, 'run_coop.missing_channels')]:
        with patch(next_step, side_effect=AssertionError('Started without index')), patch('time.sleep') as sleep:
            with pytest.raises(RuntimeError, match='after 3 attempts'):
                start()
            assert sleep.call_count == 2


def test_missing_corrupt_or_partial_index_aborts_import_and_can_be_repaired(temporary_index):
    from Application.main import save_listings_to_mongodb

    snapshot, payload, manifest = temporary_index
    snapshot.with_name('vienna-index.json').write_bytes(manifest)
    with patch('Application.main.pymongo.MongoClient') as client, patch('time.sleep') as sleep:
        for content in [None, b'not-gzip', payload[:-10], gzip.compress(b'{}')]:
            if content is not None:
                snapshot.write_bytes(content)
            with pytest.raises(RuntimeError, match='Vienna address index'):
                save_listings_to_mongodb([object()])
            assert sleep.call_count == 2
            sleep.reset_mock()
        client.assert_not_called()
    snapshot.write_bytes(payload)
    assert geocode_listing({'address': 'Schottengasse 1, 1010 Wien'})['coordinate_source'] == 'exact'


def test_street_match_preserves_a_valid_publisher_pin_until_an_entrance_matches():
    coords = {'lat': 48.2271, 'lon': 16.4424}
    ad = dict(bezirk='1220', address='Lange Allee', coordinate_source='publisher', coordinates=coords)
    location = geocode_listing(ad.copy())
    assert location['coordinates'] == coords and location['coordinate_source'] == 'publisher'
    assert location['coordinate_precision_m'] is None
    assert geocode_listing(location.copy()) == location
    exact = geocode_listing(dict(ad, address='Lange Allee 6A'))
    assert exact['coordinate_source'] == 'exact'
    assert exact['coordinates'] == {'lat': 48.227042, 'lon': 16.442549}
    for fallback in [dict(ad, coordinates={'lat': 49, 'lon': 16.4}), dict(ad, coordinate_source='landmark')]:
        assert geocode_listing(fallback)['coordinate_source'] == 'street'


@pytest.mark.parametrize('lat, lon', [(48.193, 16.355), (48.2, 16.36)])
def test_publisher_pin_in_or_near_the_district_takes_priority_over_station(lat, lon):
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
                                    coordinates={'lat': 48.2, 'lon': 16.34})) == result
        ad = dict(title='Wohnung nahe Hütteldorfer Straße U-Bahn', address='Wien, 14. Bezirk, Penzing',
                  coordinate_source='publisher', coordinates={'lat': 48.208355, 'lon': 16.372503})
        inferred = geocode_listing(ad.copy())
        assert inferred['coordinate_source'] == 'landmark'
        assert inferred['coordinates'] == geocode_listing(dict(ad, bezirk='1140'))['coordinates']
        assert 'bezirk' not in inferred
        fetch.assert_not_called()


def test_rejected_publisher_pin_is_reported_without_disclosing_coordinates(caplog):
    row = geocode_listing(dict(bezirk='1010', coordinate_source='publisher',
                               coordinates={'lat': 48.44444, 'lon': 16.45454}))
    assert row['coordinate_source'] == 'none'
    assert 'publisher' in caplog.text
    assert '48.44444' not in caplog.text and '16.45454' not in caplog.text


def test_publisher_pin_can_veto_but_never_supply_an_entrance():
    ad = dict(address='Wien, 17. Bezirk, Hernals', bezirk='1170', coordinate_source='publisher')
    for title, coords in [
        ('Altbau || Sandleitengasse 68', {'lat': 48.216, 'lon': 16.3249}),
        ('Sandleitengasse', {'lat': 48.223746, 'lon': 16.306636}),
    ]:
        result = geocode_listing(dict(ad, title=title, coordinates=coords))
        assert result['coordinate_source'] == 'publisher'
        assert result['coordinates'] == coords


BODY = 'Mitten im begehrten 9. Wiener Gemeindebezirk entsteht in der Augasse 17 ein modernes Neubauprojekt.'
DISTRICT_ONLY = dict(address='1090 Wien, Alsergrund', bezirk='1090', title='Wohnen im Herzen von Alsergrund')


def test_the_ad_body_names_the_door_when_the_location_gives_only_the_district():
    for field in ('description', 'purchase_description'):
        row = geocode_listing(dict(DISTRICT_ONLY, **{field: BODY}))
        assert row['address'] == 'Augasse 17, 1090 Wien'
        assert (row['coordinate_source'], row['coordinates']) == ('exact', {'lat': 48.231469, 'lon': 16.356845})
        assert geocode_listing(dict(row)) == row
    # Willhaben stores its text in lower case, and project names shout.
    for text in ('traumhaft wohnen in der augasse 17.', '1090 Wien | AUGASSE 17 | TOP 5'):
        assert geocode_listing(dict(DISTRICT_ONLY, description=text))['address'] == 'Augasse 17, 1090 Wien'
    assert geocode_listing(dict(DISTRICT_ONLY, description='In der Liechtensteinstraße 21-23 entsteht ein Neubau.')) \
        ['address'] == 'Liechtensteinstraße 21-23, 1090 Wien'
    # New-build ads close with the trustee's own address, in any district.
    for office in ('Schottenring 19, 1010 Wien', 'Nußdorfer Straße 33'):
        trustee = f'{BODY} Die Treuhandabwicklung ist gebunden an Muster Rechtsanwälte GmbH, {office}.'
        assert geocode_listing(dict(DISTRICT_ONLY, description=trustee))['address'] == 'Augasse 17, 1090 Wien'


@pytest.mark.parametrize('body', [
    'Die Volksschule, Augasse 17, ist gleich ums Eck.',
    'Besichtigung nach Vereinbarung, Treffpunkt Augasse 17.',
    'Ruhige Lage nahe Augasse 17 und Liechtenwerder Platz.',
    BODY + ' Unser Büro: Nußdorfer Straße 33.',
    BODY + ' Weitere Wohnungen finden Sie in der Liechtensteinstraße 23.',
    'Zur Nußdorfer Straße 5 Gehminuten, U6 Nußdorfer Straße 2 Stationen, Augasse 300 m.',
    'Bus 24A 1 Gehminute U1 Kagraner Platz 7 Busminuten',
    'In der Schottengasse 1 entsteht ein Neubau.',
    'In der Augasse 17, 1020 Wien entsteht ein Neubau.',
    '1020 Wien, Augasse 17: Neubau.',
    'Neubau in der Augasse 17 + 19.',
    'Neubau in der Augasse 17 - 19.',
    'Neubau in der Augasse 17 / 19.',
    'Neubau in der Augasse 17 /19.',
    'Neubau in der Augasse 17+19.',
    'Neubau in der Augasse 17 A-C.',
    BODY + ' Musterwohnung: Liechtensteinstraße 23 Wohnung 5.',
    'In der Augasse 17 befindet sich unser Büro.',
    'In der Augasse 17, 1090 Wien, befindet sich unser Büro.',
    'Die Augasse liegt im 9. Bezirk.',
])
def test_the_ad_body_never_supplies_a_nearby_place_an_office_or_one_of_several_doors(body):
    for code in ('1090', '1220'):
        row = geocode_listing(dict(DISTRICT_ONLY, bezirk=code, address=f'{code} Wien', description=body))
        assert (row['address'], row['coordinate_source']) == (f'{code} Wien', 'none')


def test_the_ad_body_never_replaces_an_advertised_street_or_contradicts_the_publisher_pin():
    for address in ('Liechtensteinstraße, 1090 Wien', 'Musterweg 5, 1090 Wien'):
        assert geocode_listing(dict(DISTRICT_ONLY, address=address, description=BODY))['address'] == address
    # A headline the stricter headline rules refuse stays refused where a portal repeats it in the body.
    for title in ('Augasse 17 - Balkon', 'Altbau in der Liechtensteinstraße | Augasse 17'):
        row = geocode_listing(dict(DISTRICT_ONLY, address='1090 Wien', title=title, description=title.lower() + ', 1090 wien'))
        assert row['address'] == '1090 Wien' and row['coordinate_source'] != 'exact'
    # A headline naming another door is not overruled by the body.
    for title in ('Augasse 19', 'Augasse 19 – 3 Zimmer', 'Augasse 999 - Neubau'):
        for address in ('1090 Wien', '1090 Wien, Alsergrund'):
            row = geocode_listing(dict(DISTRICT_ONLY, address=address, title=title, description=BODY))
            assert row['address'] == address and row['coordinate_source'] != 'exact'
    contact = BODY[:-1] + ', für nähere Informationen kontaktieren Sie unser Büro.'
    assert geocode_listing(dict(DISTRICT_ONLY, description=contact))['address'] == 'Augasse 17, 1090 Wien'
    # A headline about transit does not introduce the body's door as a nearby place.
    assert geocode_listing(dict(DISTRICT_ONLY, title='U-Bahn-Nähe | Erstbezug', description=BODY)) \
        ['address'] == 'Augasse 17, 1090 Wien'
    pinned = dict(DISTRICT_ONLY, description=BODY, coordinate_source='publisher')
    near = geocode_listing(dict(pinned, coordinates={'lat': 48.232469, 'lon': 16.356845}))
    assert (near['address'], near['coordinate_source']) == ('Augasse 17, 1090 Wien', 'exact')
    far = {'lat': 48.227469, 'lon': 16.356845}
    row = geocode_listing(dict(pinned, coordinates=far))
    assert (row['address'], row['coordinate_source'], row['coordinates']) == ('1090 Wien, Alsergrund', 'publisher', far)
