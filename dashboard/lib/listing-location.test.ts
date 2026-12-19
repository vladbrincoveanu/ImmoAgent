import { expect, jest, test } from '@jest/globals';
import examples from '../tests/vienna-addresses.json';
import fs from 'node:fs';
import { gzipSync } from 'node:zlib';
import { PHASE_PRODUCTION_BUILD } from 'next/constants';
import nextConfig from '../next.config';
import { listingLocation } from './listing-location';
import { DISTRICT_CENTROIDS } from './district-centroids';

const legacy = { bezirk: '1220', coordinates: { lat: 48.21, lon: 16.37 }, coordinate_source: 'exact' };

test('build rejects incomplete data and live reads recover after a transient index failure', () => {
  jest.isolateModules(() => {
    const { listingLocation: locate } = require('./listing-location') as typeof import('./listing-location');
    const ad = { ...legacy, address: 'Hausfeldstraße 116' };
    const log = jest.spyOn(console, 'error').mockImplementation(() => {});
    jest.useFakeTimers();
    try {
      const read = jest.spyOn(fs, 'readFileSync');
      read.mockReturnValueOnce(gzipSync('{}'));
      expect(() => nextConfig(PHASE_PRODUCTION_BUILD)).toThrow('checksum mismatch');
      const payload = fs.readFileSync('data/vienna-addresses.json.gz');
      read.mockReturnValueOnce(payload).mockReturnValueOnce('{"features":[]}');
      expect(() => nextConfig(PHASE_PRODUCTION_BUILD)).toThrow('Incomplete Vienna district boundaries');
      read.mockImplementationOnce(() => { throw new Error('unavailable'); });
      expect(locate(ad).coordinate_source).toBe('district');
      expect(locate(ad).coordinate_source).toBe('district');
      expect(log).toHaveBeenCalledTimes(1);
      jest.advanceTimersByTime(60_000);
      expect(locate(ad).coordinate_source).toBe('exact');
    } finally {
      jest.restoreAllMocks();
      jest.useRealTimers();
    }
  });
});

test('approximate pins keep their original position near district boundaries', () => {
  for (const coordinates of [{ lat: 48.225, lon: 16.55 }, { lat: 48.21, lon: 16.425 }]) {
    expect(listingLocation({ ...legacy, coordinate_source: 'publisher', coordinates })).toEqual({
      coordinate_source: 'publisher', coordinates,
    });
  }
  for (const coordinates of [{ lat: 48.21, lon: 16.61 }, { lat: 48.1, lon: 16.26 }]) {
    expect(listingLocation({ ...legacy, coordinate_source: 'landmark', coordinates })).toEqual({
      coordinate_source: 'landmark', coordinates,
    });
  }
});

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

test('a valid publisher pin beats a street midpoint, but only a verified entrance is exact', () => {
  const ad = { ...legacy, address: 'Lange Allee', coordinate_source: 'publisher',
    coordinates: { lat: 48.2271, lon: 16.4424 } };
  expect(listingLocation({ ...ad, address: 'Lange Allee 6A', title: 'Lange Allee 7, 1220 Wien' })).toEqual({
    coordinate_source: 'publisher', coordinates: ad.coordinates, street_label: 'Lange Allee, 1220 Wien',
  });
  expect(listingLocation({ ...ad, address: 'Lange Allee 6A' })).toMatchObject({
    coordinate_source: 'exact', coordinates: { lat: 48.227042, lon: 16.442549 },
  });
  const street = listingLocation({ ...legacy, address: ad.address });
  expect(listingLocation({ ...ad, coordinates: { lat: 49, lon: 16.4 } })).toEqual(street);
  expect(listingLocation({ ...ad, coordinate_source: 'landmark' })).toEqual(street);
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
  expect(listingLocation({ ...legacy, coordinate_source: 'publisher' }).coordinate_source).toBe('district');
  expect(listingLocation({ ...legacy, bezirk: '1010', coordinate_source: 'publisher' }).coordinate_source).toBe('publisher');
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

test.each(examples)('Vienna location %# in $bezirk', ad => {
  const match = listingLocation(ad);
  expect(match.coordinate_source).toBe(ad.label ? 'exact' : ad.street ? 'street' : 'district');
  expect(match.entrance_label).toBe(ad.label);
  expect(match.street_label).toBe(ad.street);
  if (ad.point) {
    expect(match.coordinates?.lat).toBeCloseTo(ad.point[0], 7);
    expect(match.coordinates?.lon).toBeCloseTo(ad.point[1], 7);
  }
});

test('a missing district can use the postcode from the advertised address', () => {
  const ad = { address: 'Hausfeldstraße 116, 1220 Wien' };
  expect(listingLocation(ad)).toEqual(listingLocation({ ...ad, bezirk: '1220' }));
  expect(listingLocation({ ...ad, bezirk: '9999' }).coordinate_source).toBe('none');
  expect(listingLocation({ address: 'Wien, 14. Bezirk, Hietzing' }).coordinate_source).toBe('none');
});

test('a publisher pin can contradict a title address but never supply a missing house number', () => {
  const ad = { address: 'Wien, 17. Bezirk, Hernals', bezirk: '1170', coordinate_source: 'publisher',
    coordinates: { lat: 48.216, lon: 16.3249 } };
  expect(listingLocation({ ...ad, title: 'Altbau || Sandleitengasse 68' })).toEqual({
    coordinates: ad.coordinates, coordinate_source: 'publisher',
  });
  expect(listingLocation({ ...ad, address: 'Sandleitengasse', title: 'Altbau || Sandleitengasse 68' })).toEqual({
    coordinates: ad.coordinates, coordinate_source: 'publisher', street_label: 'Sandleitengasse, 1170 Wien',
  });
  const coordinates = { lat: 48.223746, lon: 16.306636 };
  expect(listingLocation({ ...ad, coordinates, title: 'Sandleitengasse' })).toEqual({
    coordinates, coordinate_source: 'publisher',
  });
});
