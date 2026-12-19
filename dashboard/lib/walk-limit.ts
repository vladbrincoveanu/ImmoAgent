import type { Coordinates } from './types';

type WalkOrigin = { coordinate_source?: string | null; coordinates?: Coordinates | null };

// A street midpoint can put the same property on the wrong side of a time limit.
// Use the same rule for the map, the list and the active-filter notice.
export function walkLimit(maxCommute: string, destLat: string, destLon: string, includeUnknown: boolean) {
  const minutes = Number(maxCommute);
  const lat = Number(destLat);
  const lon = Number(destLon);
  if (!destLat || !destLon || ![minutes, lat, lon].every(Number.isFinite) || minutes <= 0) return null;

  function estimate(listing: WalkOrigin) {
    const point = listing.coordinates;
    if (listing.coordinate_source !== 'exact' || !point) return null;
    const radians = Math.PI / 180;
    const dLat = (lat - point.lat) * radians;
    const dLon = (lon - point.lon) * radians;
    const x = Math.sin(dLat / 2) ** 2 + Math.cos(point.lat * radians) * Math.cos(lat * radians) * Math.sin(dLon / 2) ** 2;
    const km = 2 * 6371 * Math.asin(Math.sqrt(x));
    return Math.round(km / 4.8 * 60);
  }

  function matches(listing: WalkOrigin) {
    const time = estimate(listing);
    return time == null ? includeUnknown : time <= minutes;
  }

  return { minutes, matches, estimate, includeUnknown };
}
