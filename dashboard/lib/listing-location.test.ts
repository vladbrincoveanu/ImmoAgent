import { expect, test } from '@jest/globals';
import { listingLocation } from './listing-location';
import { DISTRICT_CENTROIDS } from './district-centroids';

const legacy = { bezirk: '1220', coordinates: { lat: 48.21, lon: 16.37 }, coordinate_source: 'exact' };

test('only an unambiguous advertised entrance qualifies, including postcode-first listings', () => {
  for (const address of ['1220 Wien,\u00a0Hausfeldstraße 116/1/5', 'Hausfeldstrasse 116, 1220 Wien', 'Hausfeldstr. 116']) {
    expect(listingLocation({ ...legacy, address })).toMatchObject({
      coordinate_source: 'exact', coordinates: { lat: 48.24214, lon: 16.492445 },
    });
  }
  expect(listingLocation({ address: 'Schottengasse 6–8/38', bezirk: '1010' }).coordinate_source).toBe('exact');
  expect(listingLocation({ address: 'Fahrbachgasse 6-8/38', bezirk: '1210' }).coordinate_source).toBe('street');
});

test('street medians never inherit a house number from a legacy exact pin', () => {
  const match = listingLocation({ ...legacy, address: 'Lange Allee, 1220 Wien' });
  expect(match.coordinate_source).toBe('street');
  expect(match.coordinates).not.toEqual(legacy.coordinates);
  expect(listingLocation({ ...legacy, address: 'Lange Allee 987' })).toEqual(match);
});

test('district-only, conflicting, ambiguous, or corrupt evidence cannot yield a property pin', () => {
  for (const address of ['1220 Wien', null, 'Lobaugasse 25, 1210 Wien', 'Lobaugasse 25, Hausfeldstraße 116', {}]) {
    expect(listingLocation({ ...legacy, address })).toEqual({
      coordinate_source: 'district', coordinates: DISTRICT_CENTROIDS['1220'],
    });
  }
  for (const coordinates of [null, { lat: Infinity, lon: 16.4 }, { lat: 16.4, lon: 48.2 }, { lat: 49, lon: 16.4 }]) {
    expect(listingLocation({ ...legacy, coordinate_source: 'publisher', coordinates }).coordinate_source).toBe('district');
  }
  expect(listingLocation({ ...legacy, coordinate_source: 'publisher' }).coordinate_source).toBe('publisher');
  expect(listingLocation({ ...legacy, bezirk: '__proto__' })).toEqual({ coordinate_source: 'none', coordinates: null });
});

test('headlines can complete a matching street but cannot override conflicting evidence', () => {
  const ad = { ...legacy, address: 'Lange Allee, 1220 Wien' };
  expect(listingLocation({ ...ad, title: 'Lange Allee 6A - Eigentum in 1220 Wien' })).toMatchObject({
    coordinate_source: 'exact', entrance_label: 'Lange Allee 6A, 1220 Wien',
    coordinates: { lat: 48.227042, lon: 16.442549 },
  });
  for (const title of ['Lange Allee 6A+7', 'Lange Allee 6 min zur U-Bahn', 'Lange Allee 6A, 1210 Wien', 'Near Lange Allee 6A']) {
    expect(listingLocation({ ...ad, title }).coordinate_source).toBe('street');
  }
  expect(listingLocation({ ...ad, address: 'Lange Allee 6A', title: 'Lobaugasse 25 - Neubau' }).coordinate_source).toBe('street');
});
