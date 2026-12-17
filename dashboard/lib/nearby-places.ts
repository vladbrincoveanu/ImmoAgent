// Server only. No listing coordinates are sent to the city or a geocoder.
import data from '@/data/vienna-places.json';
import { listingLocation } from './listing-location';
import { nearest, position } from './nearest';
import { nearestTransit } from './transit';
import type { Places } from './types';

function prepare(rows: (string | number)[][]) {
  return (rows as [number, number, string][]).map(([lat, lon, name]) =>
    ({ ...position(lat, lon), name }));
}

const park = prepare(data.park);
const pharmacy = prepare(data.pharmacy);
const primarySchool = prepare(data.primary_school);
const playground = prepare(data.playground);

export function surroundings(pin: ReturnType<typeof listingLocation>) {
  const transit = nearestTransit(pin);
  // One origin policy for stops and places. A station or a district centre
  // says nothing about which amenities are actually near the advertised flat.
  if (!transit || !pin.coordinates) return { transit, places: null };
  const home = position(pin.coordinates.lat, pin.coordinates.lon);
  function closest(points: typeof park) {
    const { point, distance_m } = nearest(home, points);
    return { name: point.name, distance_m };
  }
  const places: Places = {
    park: closest(park), pharmacy: closest(pharmacy),
    primary_school: closest(primarySchool), playground: closest(playground),
  };
  return { transit, places };
}

export function listingWithArea(ad: Record<string, unknown>) {
  const pin = listingLocation(ad);
  return { ...pin, ...surroundings(pin) };
}
