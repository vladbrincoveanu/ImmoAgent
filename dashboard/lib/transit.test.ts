import { expect, test } from '@jest/globals';
import { listingWithTransit, nearestTransit } from './transit';

test('a verified entrance gets the nearest platform of each mode across district boundaries', () => {
  const { transit } = listingWithTransit({ address: 'Schottengasse 1/5', bezirk: '1010' });
  expect(transit).toMatchObject({
    origin: 'exact',
    bus: { name: 'Teinfaltstraße', distance_m: 81, lines: '1A' },
    metro: { name: 'Schottentor', distance_m: 317, lines: 'U2' },
    tram: { name: 'Schottentor', distance_m: 208 },
  });
});

test('street and publisher estimates retain their real origin, including at a platform', () => {
  const street = listingWithTransit({ address: 'Lange Allee', bezirk: '1220' });
  expect(street.transit?.origin).toBe('street');
  const pin = { coordinate_source: 'publisher', coordinates: { lat: 48.200961, lon: 16.3692 } };
  expect(listingWithTransit({ ...pin, bezirk: '1040' }).transit).toMatchObject({
    origin: 'publisher', metro: { name: 'Karlsplatz', distance_m: 0 },
  });
});

test('a district centre or landmark is never treated as a home, even at a station', () => {
  for (const coordinate_source of ['district', 'landmark', 'none'] as const) {
    expect(nearestTransit({ coordinate_source, coordinates: { lat: 48.200961, lon: 16.3692 } })).toBeNull();
  }
  expect(listingWithTransit({ bezirk: '1020', coordinate_source: 'exact', coordinates: { lat: 48.2, lon: 16.37 } }).transit).toBeNull();
  expect(nearestTransit({ coordinate_source: 'exact', coordinates: null })).toBeNull();
});
