import { randomUUID } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import type { Binary, Db, Document, ObjectId } from 'mongodb';
import { buildMarketReport, marketProjection } from './market-history';
import { marketSaleAd } from './purchase-quality';
import { purchasePricePerSqmConditions } from './purchase-listing-query';
import { DISTRICT_CENTROIDS } from './district-centroids';

// The scheduled job runs this file outside Next. Keep next/server and next/cache out of it.
export const areas = {
  all: { $gt: 0 }, small: { $gt: 0, $lt: 50 }, medium: { $gte: 50, $lt: 80 }, large: { $gte: 80 },
};
export type Size = keyof typeof areas;

// Catch-up days are judged on a portal's ads across Vienna, so a district report needs all 23 districts too.
// They are also judged on every floor area, so sizeFilter is applied to the rows afterwards.
export const marketMatch = (bezirk: unknown, sourceFilter?: Document) => [
  { $match: { ...marketSaleAd, bezirk, price_total: { $gt: 0 }, area_m2: areas.all } },
  { $match: { $and: [...purchasePricePerSqmConditions(), ...(sourceFilter ? [sourceFilter] : [])] } },
];
export function sizeFilter(size: Size) {
  const { $gte = 0, $lt = Infinity } = areas[size] as { $gte?: number; $lt?: number };
  return (row: Document) => row.area_m2 >= $gte && row.area_m2 < $lt;
}

// Bump the version when the report's shape changes. The site then ignores older reports.
const version = 'market-v1';
// Runs land 3 to 7 hours apart, so a day survives two failed runs in a row. Beyond that the
// report's count of ads checked within 24 hours would cover none of today.
const maxAgeMs = 24 * 3600_000;
// Ads average about 540 bytes here. MongoDB can slow each connection to about 107 KB/s.
const partRows = 1000;

type Entry = { _id: string; created: Date; generation?: string; payload?: Binary | Buffer; expires?: Date };
const reports = (db: Db) => db.collection<Entry>('market_reports');
const reportId = (generation: string, district: string | null, size: Size) => `${generation}/${district ?? 'city'}/${size}`;

async function readHistory(db: Db) {
  const options = { signal: AbortSignal.timeout(3 * 60_000) };
  const listings = db.collection('listings');
  // The first ID of every further part. The outer parts stay open so that no ad falls between two.
  const districts = await listings.aggregate<{ _id: string; starts: ObjectId[] }>([
    ...marketMatch({ $in: Object.keys(DISTRICT_CENTROIDS) }),
    { $project: { bezirk: 1 } }, { $sort: { _id: 1 } },
    { $group: { _id: '$bezirk', ids: { $push: '$_id' } } },
    { $project: { starts: { $map: { input: { $range: [partRows, { $size: '$ids' }, partRows] },
      in: { $arrayElemAt: ['$ids', '$$this'] } } } } },
  ], options).toArray();
  const [scans, ...parts] = await Promise.all([
    db.collection('scan_runs').find({}, { ...options, projection: { _id: 0, started_at: 1 } }).toArray(),
    ...districts.flatMap(({ _id, starts }) => [null, ...starts].map((from, i) => listings.aggregate([
      { $match: { $and: [from ? { _id: { $gte: from } } : {}, starts[i] ? { _id: { $lt: starts[i] } } : {}] } },
      ...marketMatch(_id), { $project: marketProjection },
    ], { ...options, batchSize: 2 * partRows }).toArray())),
  ]);
  // An ad that moves to another district during the read can be in two parts.
  const rows = [...new Map(parts.flat().map(row => [String(row._id), row])).values()];
  return { rows, scans: scans.map(run => run.started_at) };
}

// Publish all selections together. A failed run leaves the last complete reports in use.
export async function publishMarketReports(db: Db) {
  const { rows, scans } = await readHistory(db);
  if (!rows.length) throw new Error('Empty market history. Keeping the last complete reports.');
  const now = Date.now();
  const generation = randomUUID();
  const created = new Date(now);
  // Readers refuse older reports, so every document can expire on its own, even after a failed run.
  const expires = new Date(now + maxAgeMs);
  const batches: Entry[][] = [];
  for (const district of [null, ...Object.keys(DISTRICT_CENTROIDS)]) {
    const batch: Entry[] = [];
    for (const size of Object.keys(areas) as Size[]) {
      const report = await buildMarketReport(rows, district, now, scans, sizeFilter(size));
      batch.push({ _id: reportId(generation, district, size), created, expires, payload: gzipSync(JSON.stringify(report)) });
    }
    batches.push(batch);
  }
  const collection = reports(db);
  await collection.createIndex({ expires: 1 }, { expireAfterSeconds: 0 });
  await Promise.all(batches.map(batch => collection.insertMany(batch)));
  await collection.replaceOne({ _id: version }, { created, generation }, { upsert: true });
  return { ads: rows.length, reports: batches.flat().length };
}

// Aborting a read can leave its request waiting on the socket. Bound the caller's wait too.
export function withDeadline<T>(ms: number, read: (signal: AbortSignal) => Promise<T>) {
  const signal = AbortSignal.timeout(ms);
  const expired = new Promise<never>((_, reject) => {
    signal.addEventListener('abort', () => reject(signal.reason), { once: true });
  });
  return Promise.race([read(signal), expired]);
}

// The page gives up after 20 seconds. Both reads together stay below that.
// The latest complete set, or null before the first run and once it is too old.
export async function latestMarketReports(db: Db) {
  const latest = await withDeadline(3000, signal => reports(db).findOne({ _id: version }, { signal, maxTimeMS: 3000 }));
  return latest?.generation && Date.now() - latest.created.getTime() <= maxAgeMs ? latest.generation : null;
}

// Gzipped JSON as base64.
export async function storedMarketReport(db: Db, generation: string, district: string | null, size: Size) {
  const part = await withDeadline(10_000, signal =>
    reports(db).findOne({ _id: reportId(generation, district, size) }, { signal, maxTimeMS: 10_000 }));
  if (!part?.payload) throw new Error('Missing market report');
  return part.payload.toString('base64');
}
