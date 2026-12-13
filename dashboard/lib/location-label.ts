import type { CoordinateSource } from './types';

export const locationLabel: Record<CoordinateSource, string> = {
  exact: 'Verified entrance',
  street: 'Street only',
  district: 'District only',
  publisher: 'Approximate pin',
  landmark: 'Near landmark',
  none: 'Location unavailable',
};
