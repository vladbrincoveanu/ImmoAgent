// This module is shared by the static city heat map and the interactive
// entrance report. Only the Location tab needs the full point catalogue.
import transit from '@/data/vienna-transit.json';
import places from '@/data/vienna-places.json';
import life from '@/data/vienna-life.json';
import markets from '@/public/vienna-supermarkets.json';
import { nearest, position } from './nearest';
import { limits } from './neighbourhood';
import type { Coordinates } from './types';

export const dates = { transit: transit.date, places: places.date, life: life.date, markets: markets.date };

function layer(label: string, half: number, rows: (string | number)[][]) {
  const points = (rows as [number, number, string, string?][]).map(([lat, lon, name, lines]) =>
    ({ lat, lon, name: lines ? name + ' · ' + lines : name, ...position(lat, lon) }));
  return { label, half, points };
}

export const layers = {
  metro: layer('U-Bahn', limits.metro, transit.metro),
  tram: layer('Tram', limits.tram, transit.tram),
  bus: layer('Bus', limits.bus, transit.bus),
  taxi: layer('Taxi stand', 900, life.taxi),
  supermarket: layer('Supermarket', 500, markets.supermarket),
  pharmacy: layer('Pharmacy', limits.pharmacy, places.pharmacy),
  gp: layer('GP practice', 600, life.gp),
  park: layer('Park', limits.park, places.park),
  pool: layer('Swimming pool', 1800, life.pool),
  primary: layer('Public primary school', limits.primary_school, places.primary_school),
  secondary: layer('Public secondary school', 1200, life.secondary),
  kindergarten: layer('Kindergarten', 500, places.kindergarten),
  playground: layer('Playground', limits.playground, places.playground),
  university: layer('University', 2000, life.university),
  library: layer('Library', 1500, life.library),
};
export type Kind = keyof typeof layers;
export const kinds = Object.keys(layers) as Kind[];

export const groups = {
  transport: { label: 'Transport', kinds: ['metro', 'tram', 'bus', 'taxi'] },
  errands: { label: 'Shops & health', kinds: ['supermarket', 'pharmacy', 'gp'] },
  outdoors: { label: 'Parks & pools', kinds: ['park', 'pool'] },
  family: { label: 'Schools & play', kinds: ['primary', 'secondary', 'kindergarten', 'playground'] },
  study: { label: 'Study', kinds: ['university', 'library'] },
  air: { label: 'Air quality', kinds: [] },
} as const;
export type Group = keyof typeof groups;
export const groupKeys = Object.keys(groups) as Group[];

export const profiles = {
  Everyday:  { transport: 25, errands: 25, outdoors: 15, family: 10, study: 10, air: 15 },
  Family:    { transport: 15, errands: 15, outdoors: 15, family: 35, study:  0, air: 20 },
  Student:   { transport: 30, errands: 15, outdoors: 10, family:  0, study: 35, air: 10 },
  Commuter:  { transport: 50, errands: 20, outdoors: 10, family:  5, study:  0, air: 15 },
};
export type Profile = keyof typeof profiles;
export const profileKeys = Object.keys(profiles) as Profile[];

export const stations = life.air.map(s => ({ ...s, ...position(s.lat, s.lon) }));
const particleStations = stations.filter(s => s.pm25 !== null && s.pm10 !== null);
export const cityMean = { no2: 16, pm25: 10 };
export const airRange = 3000;

// The city's annual mean earns 50. Fade the nearest monitor's deviation
// back to neutral over 3 km so remote stations don't decide a local score.
function airPoints(value: number, mean: number, metres: number) {
  return 50 + 50 * (1 - value / mean) * Math.max(0, 1 - metres / airRange);
}

export function proximity(distance: number, half: number) {
  return 100 / (1 + (distance / half) ** 2);
}

type Place = (typeof layers)[Kind]['points'][number];

export function assess({ lat, lon }: Coordinates) {
  const home = position(lat, lon);
  const no2 = nearest(home, stations);
  const particles = nearest(home, particleStations);
  const nearby = {} as Record<Kind, ReturnType<typeof nearest<Place>>>;
  for (const kind of kinds) nearby[kind] = nearest(home, layers[kind].points);
  const scores = {} as Record<Group, number>;
  for (const key of groupKeys) {
    if (key === 'air') {
      scores.air = Math.round((airPoints(no2.point.no2, cityMean.no2, no2.distance_m)
        + airPoints(particles.point.pm25!, cityMean.pm25, particles.distance_m)) / 2);
    } else {
      const members = groups[key].kinds;
      const sum = members.reduce((n, k) => n + proximity(nearby[k].distance_m, layers[k].half), 0);
      scores[key] = Math.round(sum / members.length);
    }
  }
  return { scores, nearby, no2, particles };
}

export type Assessment = ReturnType<typeof assess>;

export function total(scores: Assessment['scores'], profile: Profile) {
  return Math.round(groupKeys.reduce((n, k) => n + scores[k] * profiles[profile][k], 0) / 100);
}

// Point-up hexagons in a local metre grid, centred on every other row's
// half-step. Only cells with a registered entrance are meaningful for homes.
const pitch = 300;
export const width = pitch / 74300;
export const height = pitch * Math.sqrt(3) / 2 / 111200;
export type Zone = [lat: number, lon: number, postcode: string, ...totals: number[]];

export function vertices(lat: number, lon: number): [number, number][] {
  const h = height / 3, w = width / 2;
  return [[lat + 2*h, lon], [lat + h, lon + w], [lat - h, lon + w],
    [lat - 2*h, lon], [lat - h, lon - w], [lat + h, lon - w]];
}
