// Server only. No listing coordinates are sent to the city or a geocoder.
import data from '@/data/vienna-places.json';
import roadNoise from '@/data/vienna-road-night.json';
import markets from '@/public/vienna-supermarkets.json';
import { listingLocation } from './listing-location';
import { nearest, position } from './nearest';
import { nearestTransit } from './transit';
import type { Places } from './types';

function prepare(rows: (string | number)[][]) {
  return (rows as [number, number, string][]).map(([lat, lon, name]) =>
    ({ ...position(lat, lon), coordinates: { lat, lon }, name }));
}

const park = prepare(data.park);
const pharmacy = prepare(data.pharmacy);
const primarySchool = prepare(data.primary_school);
const playground = prepare(data.playground);
const kindergarten = prepare(data.kindergarten);
const supermarket = prepare(markets.supermarket);

export function surroundings(pin: ReturnType<typeof listingLocation>, forMap = false) {
  const transit = nearestTransit(pin, forMap);
  // One origin policy for stops and places. A station or a district centre
  // says nothing about which amenities are actually near the advertised flat.
  if (!transit || !pin.coordinates) return { transit, places: null };
  const home = position(pin.coordinates.lat, pin.coordinates.lon);
  function closest(points: typeof park) {
    const { point, distance_m } = nearest(home, points);
    return { name: point.name, distance_m, ...(forMap && { coordinates: point.coordinates }) };
  }
  const places: Places = {
    park: closest(park), pharmacy: closest(pharmacy),
    primary_school: closest(primarySchool), playground: closest(playground),
    ...(forMap && { kindergarten: closest(kindergarten), supermarket: closest(supermarket) }),
  };
  return { transit, places };
}

const nightBands: Record<string, number[]> = roadNoise;

function nightRange(pin: ReturnType<typeof listingLocation>, original: Record<string, unknown>): [number, number] | null {
  if (pin.coordinate_source !== 'exact' || !pin.coordinates) return null;
  const { lat, lon } = pin.coordinates;
  const band = nightBands[lat.toFixed(6) + ',' + lon.toFixed(6)];
  if (!band) return null;
  // A linked copy can supply a house number. The requested ad must verify the same door on its own.
  const source = listingLocation(original);
  if (source.coordinate_source !== 'exact' || source.coordinates?.lat !== lat || source.coordinates.lon !== lon) return null;
  return [band[0], band[1]];
}

// Only individual listing views need marker coordinates and the extra categories.
export function listingWithArea(ad: Record<string, unknown>, detail?: { original: Record<string, unknown> }) {
  const pin = listingLocation(ad);
  return { ...pin, ...surroundings(pin, !!detail),
    ...(detail && { road_noise_night_db: nightRange(pin, detail.original) }) };
}
