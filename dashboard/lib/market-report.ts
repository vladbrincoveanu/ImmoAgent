import type { Db, Document } from 'mongodb';
import { gzipSync, gunzipSync } from 'node:zlib';
import { after } from 'next/server';
import { purchaseTabs } from './default-tab-cache';
import { buildMarketReport, dayOf, marketProjection } from './market-history';
import { marketSaleAd } from './purchase-quality';
import { purchasePricePerSqmConditions } from './purchase-listing-query';
import { DISTRICT_CENTROIDS } from './district-centroids';

export const areas = {
  all: { $gt: 0 }, small: { $gt: 0, $lt: 50 }, medium: { $gte: 50, $lt: 80 }, large: { $gte: 80 },
};

const refreshSeconds = 60;
const maxAgeSeconds = 4 * 3600;

// The city scan routinely exceeds the interactive deadline. Only publish a
// completed aggregate, never raw ads or a report scoped to an MCP user's sources.
const reports = (db: Db) => db.collection<{ _id: string; asOf: number; page: string }>('purchase_market_reports');
const city = 'city-v1';
const compress = (report: unknown) => gzipSync(JSON.stringify(report), { level: 1 }).toString('base64');

export async function publishMarketReport(db: Db) {
  const report = await readMarketReport(db, null, 'all', AbortSignal.timeout(240_000), undefined, 210_000);
  if (!report.tracked) throw new Error('Empty Market report. Keeping the last complete report.');
  await reports(db).replaceOne({ _id: city }, { asOf: report.asOf, page: compress(report) }, { upsert: true });
  return report.tracked;
}

async function publishedCity(db: Db) {
  const now = Date.now();
  const saved = await reports(db).findOne({ _id: city, asOf: { $gte: now - maxAgeSeconds * 1000, $lte: now } });
  if (saved && dayOf(saved.asOf) === dayOf(now)) return gunzipSync(Buffer.from(saved.page, 'base64')).toString();
}

function marketSnapshot(db: Db, district: string | null, size: keyof typeof areas, seconds: number) {
  const key = `market:${dayOf(Date.now())}:${district ?? 'city'}:${size}`;
  return purchaseTabs.read(key, async () => {
    const report = await loadMarketReport(db, district, size);
    // Agency-month rows can exceed Next's 2 MB per-entry limit. Compress only
    // the server-side value, keeping the full JSON response for paid readers.
    return compress(report);
  }, { revalidate: seconds, maxAgeMs: seconds * 1000 });
}

// The scheduled job should wait for a refresh so it can retry a failed rebuild.
export async function warmMarketReport(db: Db) {
  if (await publishedCity(db)) return;
  await marketSnapshot(db, null, 'all', refreshSeconds);
}

export async function dashboardMarketJson(db: Db, district: string | null, size: keyof typeof areas) {
  if (!district && size === 'all') {
    const report = await publishedCity(db);
    if (report) return report;
  }
  // The city report is warmed every two hours. Readers can use today's
  // snapshot for one availability-check cycle while Next refreshes it.
  const { page, loadedAt } = await marketSnapshot(db, district, size, maxAgeSeconds);
  // Next can send headers immediately but hold the body open during revalidation.
  // Read the same key with the shorter lifetime only after the response closes.
  if (Date.now() - loadedAt > refreshSeconds * 1000) {
    after(async () => { await marketSnapshot(db, district, size, refreshSeconds); });
  }
  return gunzipSync(Buffer.from(page, 'base64')).toString();
}

export async function loadMarketReport(db: Db, district: string | null, size: keyof typeof areas, summary?: { sourceFilter: Document }) {
  // Aborting a cursor can leave a getMore request waiting on the socket.
  // Bound the caller's wait too, so no partial result can enter the cache.
  const signal = AbortSignal.timeout(15_000);
  const expired = new Promise<never>((_, reject) => {
    signal.addEventListener('abort', () => reject(signal.reason), { once: true });
  });
  return Promise.race([readMarketReport(db, district, size, signal, summary?.sourceFilter), expired]);
}

async function readMarketReport(db: Db, district: string | null, size: keyof typeof areas, signal: AbortSignal, sourceFilter?: Document,
  maxTimeMS = 12000) {
  const options = { maxTimeMS, signal };
  const scans = await db.collection('scan_runs').find({}, { ...options, projection: { _id: 0, started_at: 1 } }).toArray();
  // Catch-up days are judged on a portal's ads across Vienna, so a district report reads all 23 districts too.
  // The database limits the speed of each connection, so read several districts side by side. A few at a time
  // leave connections and database time for other visitors. One failure fails the report and starts no more reads.
  const districts = Object.keys(DISTRICT_CENTROIDS);
  const rows: Document[][] = [];
  let next = 0;
  await Promise.all(Array.from({ length: 8 }, async () => {
    while (next < districts.length) {
      const i = next++;
      try {
        // Joining them in a fixed order keeps ads that left at the same moment in the same order.
        rows[i] = await db.collection('listings').aggregate([
          { $match: { ...marketSaleAd, bezirk: districts[i],
            price_total: { $gt: 0 }, area_m2: areas.all } },
          { $match: { $and: [...purchasePricePerSqmConditions(), ...(sourceFilter ? [sourceFilter] : [])] } },
          { $project: marketProjection },
        ], options).toArray();
      } catch (error) {
        next = districts.length;
        throw error;
      }
    }
  }));
  // Catch-up is also judged on every floor area, so the size selection is applied to the rows afterwards.
  const { $gte = 0, $lt = Infinity } = areas[size] as { $gte?: number; $lt?: number };
  return buildMarketReport(rows.flat(), district, Date.now(), scans.map(run => run.started_at),
    row => row.area_m2 >= $gte && row.area_m2 < $lt);
}
