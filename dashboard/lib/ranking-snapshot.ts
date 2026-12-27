import { gunzipSync, gzipSync } from 'node:zlib';
import { randomUUID } from 'node:crypto';
import type { Db, Document } from 'mongodb';
import { DISTRICT_CENTROIDS } from './district-centroids';
import type { PriceContext } from './price-check';

export const UNKNOWN_DISTRICT = 'unknown';
export const districts = [...Object.keys(DISTRICT_CENTROIDS), UNKNOWN_DISTRICT];
export type Market = { rows: Document[]; prices: PriceContext };
type Load = (db: Db, district: string, signal: AbortSignal) => Promise<Market>;

// Publish all districts together. A failed scan, a deployment or a missed cron
// must not evict the last complete ranking. Only superseded generations expire.
const version = 'buyer-v2';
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

type Pointer = { generation?: string; previous?: string };
type Memory = { latest?: Pointer; reading?: Promise<void>; generations: Map<string, Map<string, Promise<Market>>> };
const memories = new WeakMap<Db, Memory>();

// Parallel calls share one read. The last pointer found stays usable if a later read fails.
function readPointer(db: Db, memory: Memory) {
  return memory.reading ??= snapshots(db).findOne({ _id: version }, { timeoutMS: 3000 })
    .then(found => { if (found) memory.latest = found; })
    .finally(() => { memory.reading = undefined; });
}

async function readMarket(db: Db, generation: string, name: string): Promise<Market> {
  const part = await snapshots(db).findOne({ _id: generation + '/' + name }, { timeoutMS: 15000 });
  if (!part?.payload) throw new Error('Missing district ' + name);
  return JSON.parse(gunzipSync(Buffer.from(part.payload, 'base64')).toString());
}

// Parallel calls share a load. Forget a failed one, so the next call tries again.
function remember({ generations }: Memory, generation: string, name: string, load: () => Promise<Market>) {
  const markets = generations.get(generation) ?? new Map<string, Promise<Market>>();
  generations.set(generation, markets);
  let market = markets.get(name);
  if (!market) {
    market = load().catch(error => {
      markets.delete(name);
      throw error;
    });
    markets.set(name, market);
  }
  return market;
}

// Keep a district's previous copy only until its latest one has loaded. Compare with
// the newest pointer, as a slow call can finish after another ranking was published.
function forgetOld({ latest, generations }: Memory, used: string, names: string[]) {
  if (!latest || ![latest.generation, latest.previous].includes(used)) return;
  for (const [generation, markets] of generations) {
    if (generation === latest.generation) continue;
    if (generation !== latest.previous) generations.delete(generation);
    else if (used === latest.generation) names.forEach(name => markets.delete(name));
  }
}

export async function preparedMarkets(db: Db, names: string[], load: Load) {
  // Local development and unit fixtures can use the live inventory.
  if (!process.env.VERCEL && !process.env.PREPARED_PURCHASES) {
    const signal = AbortSignal.timeout(30_000);
    return Promise.all(names.map(name => load(db, name, signal)));
  }
  const memory: Memory = memories.get(db) ?? { generations: new Map() };
  memories.set(db, memory);
  let failure: unknown;
  await readPointer(db, memory).catch(error => {
    console.error('Could not check for a new purchase ranking', error);
    failure = error;
  });
  // Every district in one call comes from the same generation, even if another is
  // published meanwhile. Try the latest, the previous, then any complete one in memory.
  const { generation: latest, previous } = memory.latest ?? {};
  for (const generation of new Set([latest, previous, ...[...memory.generations.keys()].reverse()])) {
    if (!generation) continue;
    const complete = names.every(name => memory.generations.get(generation)?.has(name));
    if (!complete && generation !== latest && generation !== previous) continue;
    try {
      const markets = await Promise.all(names.map(name =>
        remember(memory, generation, name, () => readMarket(db, generation, name))));
      forgetOld(memory, generation, names);
      return markets;
    } catch (error) {
      console.error('Could not load prepared ranking', generation, error);
    }
  }
  if (failure) throw failure;
  // First installation only. Use the same calculator, never a second score.
  const signal = AbortSignal.timeout(50_000);
  return Promise.all(names.map(name => remember(memory, 'bootstrap', name, () => load(db, name, signal))));
}
