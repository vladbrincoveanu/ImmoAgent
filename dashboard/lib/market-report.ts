import type { Db, Document } from 'mongodb';
import { purchaseTabs } from './default-tab-cache';
import { buildMarketReport, marketProjection } from './market-history';
import { marketSaleAd } from './purchase-quality';
import { purchasePricePerSqmConditions } from './purchase-listing-query';
import { DISTRICT_CENTROIDS } from './district-centroids';

export const areas = {
  all: { $gt: 0 }, small: { $gt: 0, $lt: 50 }, medium: { $gte: 50, $lt: 80 }, large: { $gte: 80 },
};

export async function defaultMarketReport(db: Db) {
  return (await purchaseTabs.read('market', () => loadMarketReport(db, null, 'all'))).page;
}

export async function loadMarketReport(db: Db, district: string | null, size: keyof typeof areas, summary?: { sourceFilter: Document }) {
  // Catch-up days are judged on a portal's ads across Vienna, so a district report reads all 23 districts too.
  const bezirk = { $in: Object.keys(DISTRICT_CENTROIDS) };
  const options = { maxTimeMS: 12000, ...(summary && { signal: AbortSignal.timeout(15000) }) };
  const scans = await db.collection('scan_runs').find({}, { ...options, projection: { _id: 0, started_at: 1 } }).toArray();
  const rows = db.collection('listings').aggregate([
    { $match: { ...marketSaleAd, bezirk,
      price_total: { $gt: 0 }, area_m2: areas[size] } },
    { $match: { $and: [...purchasePricePerSqmConditions(), ...(summary ? [summary.sourceFilter] : [])] } },
    { $project: marketProjection },
  ], options);
  return buildMarketReport(rows, district, Date.now(), scans.map(run => run.started_at));
}
