import manifest from '../data/vienna-index.json';

// District-only pins use the median of distinct registered entrances by postcode.
export const DISTRICT_CENTROIDS: Record<string, { lat: number; lon: number }> = manifest.districtCentres;

export function getDistrictCentroid(bezirk: string | null | undefined): { lat: number; lon: number } | null {
  if (!bezirk || !Object.hasOwn(DISTRICT_CENTROIDS, bezirk)) return null;
  return DISTRICT_CENTROIDS[bezirk] ?? null;
}
