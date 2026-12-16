// Server only. Keep the platform index out of browser bundles and requests.
import platforms from '@/data/vienna-transit.json';
import { listingLocation } from './listing-location';
import type { Transit, TransitStop } from './types';

const radians = Math.PI / 180;
const radius = 6_371_000;

// On the unit sphere, the shortest chord also has the shortest surface arc.
// Prepare the stop positions once, then only three arc conversions per flat.
function position(lat: number, lon: number) {
  const scale = Math.cos(lat * radians);
  return { x: scale * Math.cos(lon * radians), y: scale * Math.sin(lon * radians), z: Math.sin(lat * radians) };
}

function prepare(rows: (string | number)[][]) {
  return (rows as [number, number, string, string][]).map(([lat, lon, name, lines]) =>
    ({ ...position(lat, lon), name, lines }));
}

const bus = prepare(platforms.bus);
const metro = prepare(platforms.metro);
const tram = prepare(platforms.tram);

function nearest(home: ReturnType<typeof position>, stops: typeof bus): TransitStop {
  let closest = stops[0];
  let best = Infinity;
  for (const stop of stops) {
    const squared = (home.x - stop.x) ** 2 + (home.y - stop.y) ** 2 + (home.z - stop.z) ** 2;
    if (squared < best) {
      closest = stop;
      best = squared;
    }
  }
  const metres = 2 * radius * Math.asin(Math.sqrt(best) / 2);
  return { name: closest.name, lines: closest.lines, distance_m: Math.round(metres) };
}

export function nearestTransit({ coordinate_source: origin, coordinates }: ReturnType<typeof listingLocation>): Transit | null {
  if (!coordinates || (origin !== 'exact' && origin !== 'publisher' && origin !== 'street')) return null;
  if (!Number.isFinite(coordinates.lat) || !Number.isFinite(coordinates.lon)) return null;
  const home = position(coordinates.lat, coordinates.lon);
  return { origin, bus: nearest(home, bus), metro: nearest(home, metro), tram: nearest(home, tram) };
}

export function listingWithTransit(ad: Record<string, unknown>) {
  const pin = listingLocation(ad);
  return { ...pin, transit: nearestTransit(pin) };
}
