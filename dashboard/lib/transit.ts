// Server only. Keep the platform index out of browser bundles and requests.
import platforms from '@/data/vienna-transit.json';
import { listingLocation } from './listing-location';
import type { Transit, TransitStop } from './types';
import { nearest, position } from './nearest';

function prepare(rows: (string | number)[][]) {
  return (rows as [number, number, string, string][]).map(([lat, lon, name, lines]) =>
    ({ ...position(lat, lon), name, lines }));
}

const bus = prepare(platforms.bus);
const metro = prepare(platforms.metro);
const tram = prepare(platforms.tram);

function stopAt(home: ReturnType<typeof position>, stops: typeof bus): TransitStop {
  const { point, distance_m } = nearest(home, stops);
  return { name: point.name, lines: point.lines, distance_m };
}

export function nearestTransit({ coordinate_source: origin, coordinates }: ReturnType<typeof listingLocation>): Transit | null {
  if (!coordinates || (origin !== 'exact' && origin !== 'publisher' && origin !== 'street')) return null;
  if (!Number.isFinite(coordinates.lat) || !Number.isFinite(coordinates.lon)) return null;
  const home = position(coordinates.lat, coordinates.lon);
  return { origin, bus: stopAt(home, bus), metro: stopAt(home, metro), tram: stopAt(home, tram) };
}

export function listingWithTransit(ad: Record<string, unknown>) {
  const pin = listingLocation(ad);
  return { ...pin, transit: nearestTransit(pin) };
}
