import type { CoordinateSource, Coordinates } from './types';

export const locationLabel: Record<CoordinateSource, string> = {
  exact: 'Verified entrance',
  street: 'Street only',
  district: 'District only',
  publisher: 'Approximate pin',
  landmark: 'Near landmark',
  none: 'Location unavailable',
};

export const addressSource = {
  href: 'https://www.data.gv.at/katalog/datasets/1d5c2411-9719-4c8f-b99d-57a5f4a4ae41',
  label: 'Datenquelle: Stadt Wien – data.wien.gv.at · CC BY 4.0',
};

export function listingMapUrl(id: string, search = new URLSearchParams()) {
  const params = new URLSearchParams(search);
  params.set('focus', id);
  return '/dashboard/map?' + params;
}

export function entranceMapUrl({ lat, lon }: Coordinates) {
  return `https://www.google.com/maps/search/?api=1&query=${lat},${lon}`;
}
