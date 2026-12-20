import { expect, test } from '@jest/globals';
import { findEntrances } from './listing-location';
import { assess, kinds, profiles, profileKeys, proximity, stations, total } from './location-score';
import { buildZones } from './location-zones';

test('a location search requires an entrance, honours the postcode and strips unit details', () => {
  expect(findEntrances('Postgasse 4').map(pin => pin.code).sort()).toEqual(['1010', '1140']);
  expect(findEntrances('1140 Vienna, Postgasse 4/7, Austria')).toMatchObject([{ label: 'Postgasse 4, 1140 Wien' }]);
  expect(findEntrances('Postgasse 4, 1130 Wien, Österreich')).toEqual([]);
  expect(findEntrances('Postgasse, 1010 Wien')).toEqual([]);
  expect(findEntrances('Linzer Straße 9999, 1140 Wien')).toEqual([]);
  expect(findEntrances('Linzer Strasse 42')).toMatchObject([{ code: '1140', lat: 48.19343, lon: 16.311162 }]);
});

test('each profile allocates 100 points and rewards different local services', () => {
  expect(proximity(0, 500)).toBe(100);
  expect(proximity(500, 500)).toBe(50);
  expect(proximity(1000, 500)).toBe(20);
  for (const profile of profileKeys) {
    expect(Object.values(profiles[profile]).reduce((a, b) => a + b)).toBe(100);
  }
  const scores = { transport: 0, errands: 0, outdoors: 0, family: 100, study: 0, air: 0 };
  expect(total(scores, 'Family')).toBe(35);
  expect(total(scores, 'Student')).toBe(0);
  expect(total({ ...scores, study: 100 }, 'Student')).toBe(35);
  expect(total({ ...scores, family: 0, transport: 100 }, 'Commuter')).toBe(50);
});

test('each pollutant uses a reporting station and remote signals become neutral', () => {
  const centre = assess(stations.find(s => s.name === 'Stephansplatz')!);
  expect(centre.no2).toMatchObject({ distance_m: 0, point: { no2: 15 } });
  expect(centre.particles).toMatchObject({ point: { name: 'Taborstraße', pm25: 11, pm10: 16 } });
  expect(assess(centre.particles.point).scores.air).toBe(40);
  expect(assess({ lat: 48.21, lon: 16.19 }).scores.air).toBe(50);
  for (const kind of kinds) expect(centre.nearby[kind].point.name).toBeTruthy();
});

test('prebuilt zones cover all Vienna districts and use the same score as the interactive map', () => {
  const zones = buildZones();
  expect(new Set(zones.map(z => z[2])).size).toBe(23);
  expect(zones.length).toBeGreaterThan(3000);
  for (const [lat, lon, , ...values] of zones.filter((_, i) => i % 200 === 0)) {
    const { scores } = assess({ lat, lon });
    expect(values).toEqual(profileKeys.map(profile => total(scores, profile)));
  }
});
