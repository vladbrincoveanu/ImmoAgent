import type { Db } from 'mongodb';
import { buildMarketReport, marketProjection } from './market-history';
import { marketSaleAd } from './purchase-quality';
import { purchasePricePerSqmConditions } from './purchase-listing-query';
import { DISTRICT_CENTROIDS } from './district-centroids';

export const areas = {
  all: { $gt: 0 }, small: { $gt: 0, $lt: 50 }, medium: { $gte: 50, $lt: 80 }, large: { $gte: 80 },
};

// The district map needs all 23 districts, even when the monthly report is filtered.
export function loadMarketReport(db: Db, district: string | null, size: keyof typeof areas) {
  const rows = db.collection('listings').aggregate([
    { $match: { ...marketSaleAd, bezirk: { $in: Object.keys(DISTRICT_CENTROIDS) },
      price_total: { $gt: 0 }, area_m2: areas[size] } },
    { $match: { $and: purchasePricePerSqmConditions() } },
    { $project: marketProjection },
  ], { maxTimeMS: 12000 });
  return buildMarketReport(rows, district);
}
