import { ACTIVE_LISTING_QUERY } from './listing-queries';
import { DISTRICT_CENTROIDS } from './district-centroids';
import { PHOTO_QUERY } from './listing-photo';

const area = { $convert: { input: '$area_m2', to: 'double', onError: 0, onNull: 0 } };

// Only advertise current, photographed Vienna purchases with meaningful detail pages.
export const indexableListing = {
  ...ACTIVE_LISTING_QUERY, ...PHOTO_QUERY,
  is_genossenschaft: { $ne: true }, coop_kind: { $ne: 'private_transfer' },
  bezirk: { $in: Object.keys(DISTRICT_CENTROIDS) },
  title: { $type: 'string' as const, $regex: /\S/ },
  area_m2: { $gt: 0 }, price_total: { $gt: 0 },
  $expr: { $and: [
    { $gte: ['$price_total', { $multiply: [area, 1000] }] },
    { $lte: ['$price_total', { $multiply: [area, 20000] }] },
  ] },
};
