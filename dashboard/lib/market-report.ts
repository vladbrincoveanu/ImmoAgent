import type { Db, Document } from 'mongodb';
import { gzipSync, gunzipSync } from 'node:zlib';
import { after } from 'next/server';
import { purchaseTabs } from './default-tab-cache';
import { buildMarketReport, dayOf, marketProjection } from './market-history';
import { areas, latestMarketReports, marketMatch, sizeFilter, storedMarketReport } from './prepared-market';
import { DISTRICT_CENTROIDS } from './district-centroids';

export { areas };

const refreshSeconds = 60;
const maxAgeSeconds = 4 * 3600;

function marketSnapshot(db: Db, district: string | null, size: keyof typeof areas, seconds: number) {
  const key = `market:${dayOf(Date.now())}:${district ?? 'city'}:${size}`;
  return purchaseTabs.read(key, async () => {
    const report = await loadMarketReport(db, district, size);
    // Agency-month rows can exceed Next's 2 MB per-entry limit. Compress only
    // the server-side value, keeping the full JSON response for paid readers.
    return gzipSync(JSON.stringify(report), { level: 1 }).toString('base64');
  }, { revalidate: seconds, maxAgeMs: seconds * 1000 });
}

// Reads the set of reports the scheduled job last published. A set never changes, so its copies
// can stay cached. The live calculation below only serves until the first set exists or after
// the last one has grown too old.
async function preparedSnapshot(db: Db, district: string | null, size: keyof typeof areas) {
  const generation = await latestMarketReports(db);
  return generation && purchaseTabs.read(`market:${generation}:${district ?? 'city'}:${size}`,
    () => storedMarketReport(db, generation, district, size), { revalidate: 24 * 3600, maxAgeMs: Infinity });
}

// The scheduled job checks here that the site can read the published city report.
// Without one it should wait for a refresh so it can retry a failed rebuild.
export async function warmMarketReport(db: Db) {
  if (await preparedSnapshot(db, null, 'all')) return;
  await marketSnapshot(db, null, 'all', refreshSeconds);
}

export async function dashboardMarketJson(db: Db, district: string | null, size: keyof typeof areas) {
  const prepared = await preparedSnapshot(db, district, size);
  if (prepared) return gunzipSync(Buffer.from(prepared.page, 'base64')).toString();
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

async function readMarketReport(db: Db, district: string | null, size: keyof typeof areas, signal: AbortSignal, sourceFilter?: Document) {
  const options = { maxTimeMS: 12000, signal };
  const scans = await db.collection('scan_runs').find({}, { ...options, projection: { _id: 0, started_at: 1 } }).toArray();
  const rows = db.collection('listings').aggregate([
    ...marketMatch({ $in: Object.keys(DISTRICT_CENTROIDS) }, sourceFilter), { $project: marketProjection },
  ], options);
  return buildMarketReport(rows, district, Date.now(), scans.map(run => run.started_at), sizeFilter(size));
}
