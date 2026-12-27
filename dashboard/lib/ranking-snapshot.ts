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

type Markets = Map<string, Market>;
type Memory = {
  latest?: { generation?: string; previous?: string };
  reading?: Promise<void>;
  generations: Map<string, Markets>; // Complete payloads only, oldest generation first.
  pending: Map<string, Promise<Market>>;
};
const memories = new WeakMap<Db, Memory>();
const LIVE = 'live';

// The two generations named by the pointer are the newest. Add an optional one just before them.
function arrange({ generations, latest }: Memory, id?: string) {
  for (const generation of [id, latest?.previous, latest?.generation]) {
    if (!generation) continue;
    const markets = generations.get(generation) ?? new Map();
    generations.delete(generation);
    generations.set(generation, markets);
  }
}

// Parallel calls share one read. The last pointer found stays usable if a later read fails.
function readPointer(db: Db, memory: Memory) {
  return memory.reading ??= snapshots(db).findOne({ _id: version }, { timeoutMS: 3000 }).then(found => {
    if (found) memory.latest = found;
    arrange(memory);
  }).finally(() => { memory.reading = undefined; });
}

async function readMarket(db: Db, generation: string, name: string): Promise<Market> {
  const part = await snapshots(db).findOne({ _id: generation + '/' + name }, { timeoutMS: 15000 });
  if (!part?.payload) throw new Error('Missing district ' + name);
  return JSON.parse(gunzipSync(Buffer.from(part.payload, 'base64')).toString());
}

// Parallel calls share a load. Only a successful one is kept.
function share({ generations, pending }: Memory, generation: string, name: string, load: () => Promise<Market>) {
  const held = generations.get(generation)?.get(name);
  if (held) return held;
  const id = generation + '/' + name;
  let market = pending.get(id);
  if (!market) {
    market = load().then(loaded => {
      generations.get(generation)?.set(name, loaded);
      return loaded;
    }).finally(() => pending.delete(id));
    pending.set(id, market);
  }
  return market;
}

// Keep the newest copy of each district, plus the fullest generation: with districts loading one
// by one, an older one can be the last that answers a citywide search. That is two copies at most.
function trim({ generations, latest, pending }: Memory) {
  const newest = [...generations].reverse();
  const most = Math.max(...newest.map(([, markets]) => markets.size));
  const fullest = newest.find(([, markets]) => markets.size === most)?.[1];
  const seen = new Set<string>();
  for (const [id, markets] of newest) {
    const loading = [...pending.keys()].some(key => key.startsWith(id + '/'));
    for (const name of [...markets.keys()]) {
      if (seen.has(name) && markets !== fullest && !loading) markets.delete(name);
      seen.add(name);
    }
    if (!markets.size && !loading && id !== latest?.generation && id !== latest?.previous) generations.delete(id);
  }
}

function fromMemory({ generations }: Memory, names: string[]) {
  const markets = [...generations.values()].reverse().find(held => names.every(name => held.has(name)));
  return markets && names.map(name => markets.get(name)!);
}

export async function preparedMarkets(db: Db, names: string[], load: Load) {
  // Local development and unit fixtures can use the live inventory.
  if (!process.env.VERCEL && !process.env.PREPARED_PURCHASES) {
    const signal = AbortSignal.timeout(30_000);
    return Promise.all(names.map(name => load(db, name, signal)));
  }
  const memory: Memory = memories.get(db) ?? { generations: new Map(), pending: new Map() };
  memories.set(db, memory);
  try {
    let failure: unknown;
    await readPointer(db, memory).catch(error => {
      console.error('Could not check for a new purchase ranking', error);
      failure = error;
    });
    // Do not wait for payloads from a database that just failed.
    const held = failure ? fromMemory(memory, names) : undefined;
    if (held) return held;
    // Every district in one call comes from the same generation, even if another is published meanwhile.
    const { generation: latest, previous } = memory.latest ?? {};
    for (const generation of [latest, previous]) {
      if (!generation) continue;
      try {
        return await Promise.all(names.map(name =>
          share(memory, generation, name, () => readMarket(db, generation, name))));
      } catch (error) {
        console.error('Could not load prepared ranking', generation, error);
      }
    }
    const last = fromMemory(memory, names);
    if (last) return last;
    if (failure) throw failure;
    // First installation, or nothing usable. Use the same calculator, never a second score.
    const signal = AbortSignal.timeout(50_000);
    return await Promise.all(names.map(name => share(memory, LIVE, name, async () => {
      const market = await load(db, name, signal);
      arrange(memory, LIVE);
      return market;
    })));
  } finally { trim(memory); }
}
