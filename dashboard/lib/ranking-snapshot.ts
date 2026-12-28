import { gunzipSync, gzipSync } from 'node:zlib';
import { randomUUID } from 'node:crypto';
import type { Db, Document } from 'mongodb';
import { BUYER_VERSION as version, READABLE_VERSIONS } from './dashboard-snapshot';
import { DISTRICT_CENTROIDS } from './district-centroids';
import type { PriceContext } from './price-check';
import { RankingPending } from './ranking-pending';

export const UNKNOWN_DISTRICT = 'unknown';
export const districts = [...Object.keys(DISTRICT_CENTROIDS), UNKNOWN_DISTRICT];
export type Market = { rows: Document[]; prices: PriceContext };
type Load = (db: Db, district: string, signal: AbortSignal) => Promise<Market>;

// Publish all districts together. A failed scan, a deployment or a missed cron
// must not evict the last complete ranking. Only superseded generations expire.
const snapshots = (db: Db) => db.collection<{ _id: string; created: Date; payload?: string;
  generation?: string; previous?: string; expires?: Date }>('purchase_rankings');

export async function publishMarkets(db: Db, load: Load) {
  const collection = snapshots(db);
  await collection.createIndex({ expires: 1 }, { expireAfterSeconds: 0 });
  const generation = randomUUID();
  const created = new Date();
  const signal = AbortSignal.timeout(12 * 60_000);
  let total = 0;
  await Promise.all(districts.map(async district => {
    const market = await load(db, district, signal);
    const payload = gzipSync(JSON.stringify(market)).toString('base64');
    total += market.rows.length;
    await collection.insertOne({ _id: generation + '/' + district, created, payload });
    console.info('Prepared purchase ranking', { district, rows: market.rows.length, bytes: payload.length });
  }));
  if (!total) throw new Error('Empty purchase market. Keeping the last complete ranking.');
  const latest = await collection.findOne({ _id: version });
  await collection.replaceOne({ _id: version }, { generation, created,
    ...(latest?.generation && { previous: latest.generation }) }, { upsert: true });
  // Leave the previous generation available for recovery and in-flight reads.
  if (latest) await collection.updateMany({ created: { $lt: latest.created }, payload: { $exists: true },
    expires: { $exists: false } }, { $set: { expires: new Date(Date.now() + 86400000) } });
  return total;
}

type Bundle = { version: string; generation: string; data: Map<string, Market> };
const hot = new WeakMap<Db, Bundle>();
const pending = new WeakMap<Db, Promise<Bundle>>();

async function readBundle(db: Db, load: Load) {
  const collection = snapshots(db);
  const last = hot.get(db);
  for (const _id of [version, ...READABLE_VERSIONS]) {
    const latest = await collection.findOne({ _id }, { timeoutMS: 3000 });
    if (last && last.generation === latest?.generation) return last;
    for (const generation of [latest?.generation, latest?.previous]) {
      if (!generation) continue;
      try {
        const data = new Map<string, Market>();
        await Promise.all(districts.map(async name => {
          const part = await collection.findOne({ _id: generation + '/' + name }, { timeoutMS: 15000 });
          if (!part?.payload) throw new Error('Missing district ' + name);
          data.set(name, JSON.parse(gunzipSync(Buffer.from(part.payload, 'base64')).toString()));
        }));
        return { version: _id, generation, data };
      } catch (error) {
        console.error('Could not load prepared ranking', generation, error);
      }
    }
    // Never swap a ranking in memory for one from an older version.
    if (last?.version === _id) return last;
  }
  // A release without its own ranking waits for the scheduled job. Calculating every
  // district for a visitor takes too long and slows the database for everyone.
  if (await collection.findOne({ _id: /^buyer-/ }, { projection: { _id: 1 }, timeoutMS: 3000 })) throw new RankingPending();
  // First installation only. Use the same calculator, never a second score.
  const data = new Map<string, Market>();
  const signal = AbortSignal.timeout(50_000);
  await Promise.all(districts.map(async name => data.set(name, await load(db, name, signal))))
    .catch(cause => { throw new RankingPending({ cause }); });
  return { version, generation: 'bootstrap', data };
}

export async function preparedMarkets(db: Db, names: string[], load: Load, currentOnly = false) {
  // Local development and unit fixtures can use the live inventory.
  if (!process.env.VERCEL && !process.env.PREPARED_PURCHASES) {
    const signal = AbortSignal.timeout(30_000);
    return Promise.all(names.map(name => load(db, name, signal)));
  }
  let read = pending.get(db);
  if (!read) {
    read = readBundle(db, load).then(bundle => {
      hot.set(db, bundle);
      return bundle;
    }).catch(error => {
      const last = hot.get(db);
      if (!last) throw error;
      console.error('Using last complete purchase ranking', error);
      return last;
    }).finally(() => pending.delete(db));
    pending.set(db, read);
  }
  const { data, version: served } = await read;
  if (currentOnly && served !== version) throw new RankingPending();
  return names.map(name => data.get(name)!);
}
