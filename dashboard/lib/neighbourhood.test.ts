import { expect, test } from '@jest/globals';
import { listingWithArea } from './nearby-places';
import { initialPriority, neighbourhoodFit } from './neighbourhood';

const place = (distance_m: number) => ({ name: 'Example', distance_m });
const stop = (distance: number) => ({ ...place(distance), lines: '10' });
const transit = { origin: 'exact' as const, metro: stop(800), tram: stop(400), bus: stop(350) };
const places = { park: place(500), pharmacy: place(600), primary_school: place(800), playground: place(500) };

test('inclusive cutoffs, with a different answer for transit and school access', () => {
  const busOnly = { ...transit, metro: stop(801), tram: stop(401) };
  expect(neighbourhoodFit(places, transit, initialPriority())).toMatchObject({
    verdict: 'Good daily access', summary: 'U-Bahn, park & pharmacy nearby',
  });
  const daily = neighbourhoodFit(places, busOnly, 'daily');
  expect(daily.summary).toContain('Bus, park & pharmacy nearby');
  expect(daily.summary).toContain('U-Bahn farther out');
  const transport = neighbourhoodFit(places, busOnly, initialPriority('urban_professional'));
  expect(transport.summary).toBe('Bus nearby · U-Bahn & tram farther out');
  const family = neighbourhoodFit({ ...places, primary_school: place(801) }, busOnly, initialPriority('growing_family'));
  expect(family.summary).toBe('Playground & park nearby · primary school farther out');
  const far = neighbourhoodFit({ ...places, park: place(501), pharmacy: place(601) }, { ...busOnly, bus: stop(351) }, 'daily');
  expect(far.verdict).toBe('Longer trips for daily needs');
  expect(far.summary).not.toContain('nearby');
});

test('nearby places use the same origin as transit and keep incomplete locations unassessed', () => {
  const home = listingWithArea({ address: 'Schottengasse 1', bezirk: '1010' });
  expect(home.places).toMatchObject({
    park: { name: 'Rockgarten', distance_m: 88 },
    primary_school: { name: 'VS Börsegasse 5' },
    playground: { name: 'Rathauspark' },
  });
  const approximate = listingWithArea({ bezirk: '1010', coordinates: home.coordinates, coordinate_source: 'publisher' });
  expect(approximate.places).toEqual(home.places);
  expect(approximate.transit?.origin).toBe('publisher');
  for (const coordinate_source of ['landmark', 'district', 'none', 'exact']) {
    expect(listingWithArea({ bezirk: '1010', coordinates: home.coordinates, coordinate_source }).places).toBeNull();
  }
  expect(listingWithArea({}).places).toBeNull();
});

test('night road noise needs a verified entrance and complete nearby bands', () => {
  const details = (ad: object) => {
    const original = { bezirk: '1100', ...ad };
    return listingWithArea(original, { original });
  };
  const door = details({ address: 'Laxenburger Straße 4' });
  // The door is in 60–64 dB. The bands at two points 11 m apart start 20 dB apart.
  expect(door.road_noise_night_db).toEqual([45, 69]);
  expect(details({ coordinate_source: 'publisher', coordinates: door.coordinates }).road_noise_night_db).toBeNull();
  expect(details({ address: 'Laxenburger Straße' }).road_noise_night_db).toBeNull();
  // One sample 5 m north of this verified entrance has no published band.
  expect(details({ address: 'Schottengasse 6–8', bezirk: '1010' }).road_noise_night_db).toBeNull();
});
