import { gunzipSync, gzipSync } from 'node:zlib';
import { randomUUID } from 'node:crypto';
import type { Db, Document } from 'mongodb';
import { BUYER_VERSION as version } from './dashboard-snapshot';
import { DISTRICT_CENTROIDS } from './district-centroids';
import type { PriceContext } from './price-check';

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

type Bundle = { generation: string; data: Map<string, Market> };
const hot = new WeakMap<Db, Bundle>();
const pending = new WeakMap<Db, Promise<Bundle>>();

async function readDistrict(db: Db, generation: string, name: string): Promise<Market> {
  const part = await snapshots(db).findOne({ _id: generation + '/' + name }, { timeoutMS: 15000 });
  if (!part?.payload) throw new Error('Missing district ' + name);
  return JSON.parse(gunzipSync(Buffer.from(part.payload, 'base64')).toString());
}

// The newest ranking as far as this server has read it. One home or one district needs only a small part.
type Parts = { generation: string; data: Map<string, Promise<Market>>; ready: Map<string, Market> };
const parts = new WeakMap<Db, Parts>();
function heldPart({ generation, data, ready }: Parts, db: Db, name: string) {
  let part = data.get(name);
  if (!part) {
    part = readDistrict(db, generation, name);
    data.set(name, part);
    part.then(market => ready.set(name, market), () => data.delete(name));
  }
  return part;
}

// Every district comes from the same ranking. Undefined means that the complete read below must answer.
async function readParts(db: Db, names: string[]) {
  const last = hot.get(db);
  let latest;
  try {
    latest = await snapshots(db).findOne({ _id: version }, { timeoutMS: 3000 });
  } catch (error) {
    // Do not ask a failing database for more. Prefer the newest ranking that has all the names.
    const ready = parts.get(db)?.ready;
    const data = ready && names.every(name => ready.has(name)) ? ready : last?.data;
    if (!data) throw error;
    console.error('Using last purchase ranking', error);
    return names.map(name => data.get(name)!);
  }
  if (!latest?.generation) return;
  const { generation } = latest;
  if (last?.generation === generation) return names.map(name => last.data.get(name)!);
  let held = parts.get(db);
  if (held?.generation !== generation) parts.set(db, held = { generation, data: new Map(), ready: new Map() });
  // Once every district is here, the complete read keeps them and releases the older ranking.
  if (held.ready.size === districts.length) return;
  const wanted = held;
  try {
    return await Promise.all(names.map(name => heldPart(wanted, db, name)));
  } catch (error) {
    console.error('Could not load part of the ranking', generation, error);
  }
}

async function readBundle(db: Db, load: Load) {
  const collection = snapshots(db);
  const latest = await collection.findOne({ _id: version }, { timeoutMS: 3000 });
  const last = hot.get(db);
  if (last && last.generation === latest?.generation) return last;
  for (const generation of [latest?.generation, latest?.previous]) {
    if (!generation) continue;
    try {
      const data = new Map<string, Market>();
      await Promise.all(districts.map(async name => {
        const held = parts.get(db);
        data.set(name, await (held?.generation === generation ? heldPart(held, db, name) : readDistrict(db, generation, name)));
      }));
      return { generation, data };
    } catch (error) {
      console.error('Could not load prepared ranking', generation, error);
    }
  }
  if (last) return last;
  // First installation only. Use the same calculator, never a second score.
  const data = new Map<string, Market>();
  const signal = AbortSignal.timeout(50_000);
  await Promise.all(districts.map(async name => data.set(name, await load(db, name, signal))));
  return { generation: 'bootstrap', data };
}

export async function preparedMarkets(db: Db, names: string[], load: Load) {
  // Local development and unit fixtures can use the live inventory.
  if (!process.env.VERCEL && !process.env.PREPARED_PURCHASES) {
    const signal = AbortSignal.timeout(30_000);
    return Promise.all(names.map(name => load(db, name, signal)));
  }
  if (names.length <= 3) {
    const found = await readParts(db, names);
    if (found) return found;
  }
  let read = pending.get(db);
  if (!read) {
    read = readBundle(db, load).then(bundle => {
      hot.set(db, bundle);
      if (parts.get(db)?.generation === bundle.generation) parts.delete(db);
      return bundle;
    }).catch(error => {
      const last = hot.get(db);
      if (!last) throw error;
      console.error('Using last complete purchase ranking', error);
      return last;
    }).finally(() => pending.delete(db));
    pending.set(db, read);
  }
  const { data } = await read;
  return names.map(name => data.get(name)!);
}
