// Server only. Keep the platform index out of browser bundles and requests.
import platforms from '@/data/vienna-transit.json';
import { listingLocation } from './listing-location';
import type { Transit, TransitStop } from './types';
import { nearest, position } from './nearest';

function prepare(rows: (string | number)[][]) {
  return (rows as [number, number, string, string][]).map(([lat, lon, name, lines]) =>
    ({ ...position(lat, lon), coordinates: { lat, lon }, name, lines }));
}

const bus = prepare(platforms.bus);
const metro = prepare(platforms.metro);
const tram = prepare(platforms.tram);

function transitOrigin({ coordinate_source: origin, coordinates }: ReturnType<typeof listingLocation>) {
  if (!coordinates || (origin !== 'exact' && origin !== 'publisher' && origin !== 'street')) return null;
  if (!Number.isFinite(coordinates.lat) || !Number.isFinite(coordinates.lon)) return null;
  return { origin, home: position(coordinates.lat, coordinates.lon) } as const;
}

// Filtering a whole inventory needs only the metro index, using the same pins as the result page.
export function metroDistance(pin: ReturnType<typeof listingLocation>) {
  const point = transitOrigin(pin);
  return point ? nearest(point.home, metro).distance_m : null;
}

export function nearestTransit(pin: ReturnType<typeof listingLocation>, forMap = false): Transit | null {
  const point = transitOrigin(pin);
  if (!point) return null;
  const { origin, home } = point;
  function stopAt(stops: typeof bus): TransitStop {
    const { point, distance_m } = nearest(home, stops);
    return { name: point.name, lines: point.lines, distance_m, ...(forMap && { coordinates: point.coordinates }) };
  }
  return { origin, bus: stopAt(bus), metro: stopAt(metro), tram: stopAt(tram) };
}

export function listingWithTransit(ad: Record<string, unknown>) {
  const pin = listingLocation(ad);
  return { ...pin, transit: nearestTransit(pin) };
}
