import type { Db } from 'mongodb';
import type { NextRequest } from 'next/server';
import { hash, nonce } from '@/lib/mcp/access';
import { accounts, accountTransaction, lockProfile, sessionCookie } from '@/lib/user';
import { FREE_COUNT, PRICE, search, type Query, type Result } from './search';
import { unitId } from './sources';

const minute = 60_000;
// Purchased comparisons cover the entire result, even if a later search changes the ranking.
export function snapshot({query,homes,info}:Result) {
  return {keys:homes.map(h=>hash(h.unit)), fingerprint:hash(JSON.stringify([query,homes,info]))};
}
// A public preview holds details only for the free homes. Only additional units can be sold.
export function previewData(result:Result) {
  const {query,checked,info,homes} = result;
  const {keys,fingerprint} = snapshot(result);
  return {query,checked,info,free:homes.slice(0,FREE_COUNT),fingerprint,keys:info.incomplete ? [] : keys.slice(FREE_COUNT)};
}
export type Preview = ReturnType<typeof previewData> & {
  _id: string; expires: Date; connection?: string;
  grant?: { owner: string; session: string; until: Date };
};
export type Order = Result & {
  fingerprint: string;
  _id: string; owner: string; ref: string; created: Date; cents: number;
  status: 'pending' | 'paid' | 'included' | 'expired'; checkout?: string;
  intent?: string; fulfilledBy?: 'return' | 'webhook'; outcome?: string;
};
type Quote = { _id: string; ref: string; owner: string; expires: Date; terms: string };
type Saved = { _id: string; owner: string; query: Query };

export const previews = (db: Db) => db.collection<Preview>('shortlist_previews');
export const orders = (db: Db) => db.collection<Order>('shortlist_orders');
export const quotes = (db: Db) => db.collection<Quote>('shortlist_quotes');
export const saved = (db: Db) => db.collection<Saved>('shortlist_saved');
const ready = new WeakSet<Db>();
async function indexes(db: Db) {
  if (ready.has(db)) return;
  await Promise.all([
    previews(db).createIndex({expires:1}, {expireAfterSeconds:0}),
    quotes(db).createIndex({expires:1}, {expireAfterSeconds:0}),
    orders(db).createIndex({owner:1,status:1}, {unique:true,partialFilterExpression:{status:'pending'}}),
    orders(db).createIndex({checkout:1}, {unique:true,sparse:true}),
    orders(db).createIndex({intent:1}, {unique:true,sparse:true}),
    orders(db).createIndex({owner:1,status:1,created:1}),
    saved(db).createIndex({owner:1}),
  ]);
  ready.add(db);
}
export const delivered = { $in: ['paid','included'] as Order['status'][] };
export const active = (id: string) => ({_id:id, expires:{$gt:new Date()}});
export async function makePreview(db: Db, query: Query, connection?: string) {
  await indexes(db);
  const result = await search(db,query);
  const p: Preview = {...previewData(result),_id:nonce(),expires:new Date(Date.now()+30*minute),
    ...(connection && {connection}) };
  await previews(db).insertOne(p);
  return p;
}

type Options = { session: import('mongodb').ClientSession; maxTimeMS: number };
export async function coverage(db: Db, owner: string, {keys,free,checked}: ReturnType<typeof previewData>, options?: Options) {
  // Match by normalized unit, including receipts that predate stable provider IDs.
  const previous = await orders(db).find({owner,status:delivered},
    {...options,projection:{homes:1,checked:1}}).sort({created:1}).toArray();
  const found = new Map(previous.flatMap(o=>o.homes.map(h=>[hash(unitId(h.unit)),{home:h,checked:o.checked}] as const)));
  const items = keys.flatMap(k=>found.has(k) ? [found.get(k)!] : []);
  return {
    homes:[...free,...items.map(i=>i.home)],
    checked:new Date(Math.min(checked.getTime(),...items.map(i=>i.checked.getTime()))),
    missing: keys.filter(k=>!found.has(k)),
    complete: keys.length > 0 && items.length === keys.length,
  };
}

// A changing timestamp by itself does not change the offer. An altered unit,
// price, cost disclosure or set of previously purchased homes always does.
export const terms = (result: Pick<Preview,'fingerprint'>, missing: string[], included: boolean) =>
  hash(JSON.stringify([result.fingerprint,missing,included ? 0 : PRICE]));
export async function quote(db: Db, owner: string, p: Preview, included: boolean, missing:string[]) {
  if (!missing.length) return null;
  const q = { _id:nonce(),owner,ref:p._id,expires:new Date(Date.now()+10*minute),terms:terms(p,missing,included) };
  await quotes(db).insertOne(q);
  return q;
}

export async function save(db: Db, req: NextRequest, owner: string, p: Preview) {
  const key = hash(owner + JSON.stringify(p.query));
  return accountTransaction(db,async options => {
    if (!await lockProfile(db,req.cookies,owner,options)) return false;
    await saved(db).updateOne({_id:key,owner},{$set:{query:p.query}},{...options,upsert:true});
    return true;
  });
}

export async function reserve(db: Db, req: NextRequest, owner: string, p: Preview, token: string, included: boolean) {
  if (!p.free || !p.keys.length) return 'expired';
  const q = await quotes(db).findOne({...active(token),ref:p._id,owner});
  if (!q) return 'expired';
  const previous = await orders(db).findOne({_id:token,owner,ref:p._id});
  if (previous) return previous.status === 'expired' ? 'expired' : previous;
  const result = await search(db,p.query);
  const fresh = previewData(result);
  if (!fresh.keys.length || p.fingerprint !== fresh.fingerprint) return 'changed';
  return accountTransaction(db,async options => {
    if (!await lockProfile(db,req.cookies,owner,options) || q.expires.getTime() <= Date.now() ||
        p.expires.getTime() <= Date.now()) return 'expired' as const;
    const {missing} = await coverage(db,owner,fresh,options);
    if (!missing.length) return 'owned' as const;
    if (q.terms !== terms(fresh,missing,included)) return 'changed' as const;
    const pending = await orders(db).findOne({owner,status:'pending'},options);
    if (pending) return pending.ref === p._id && terms(pending,missing,false) === q.terms ? pending : 'pending' as const;
    const order: Order = { ...result, fingerprint:fresh.fingerprint, _id:token, owner, ref:p._id, created:new Date(),
      cents: included ? 0 : PRICE, status:included ? 'included' : 'pending' };
    await orders(db).insertOne(order,options);
    return order;
  });
}

export async function share(db: Db, req: NextRequest, owner: string, p: Preview) {
  const session = req.cookies.get(sessionCookie)?.value;
  if (!session || !p.connection || !(await coverage(db,owner,p)).complete) return false;
  const until = new Date(Math.min(p.expires.getTime(),Date.now()+10*minute));
  const result = await previews(db).updateOne(active(p._id),{$set:{grant:{owner,session:hash(session),until}}});
  return result.matchedCount === 1;
}

// A connection is a random per-client credential, never an argument supplied by the LLM.
// Sign-out, session rotation and account deletion invalidate its read permission.
export async function readShared(db: Db, ref: string, connection: string) {
  const p = await previews(db).findOne({...active(ref),connection,'grant.until':{$gt:new Date()}});
  const g = p?.grant;
  if (!p?.free || !g || !await accounts(db).findOne({_id:g.owner,
    sessions:{$elemMatch:{digest:g.session,expires:{$gt:new Date()}}}},{projection:{_id:1}})) return null;
  const {complete,homes,checked} = await coverage(db,g.owner,p);
  return complete ? {checked,homes} : null;
}
