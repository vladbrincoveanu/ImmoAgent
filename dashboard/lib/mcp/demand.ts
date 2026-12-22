import type { Db } from 'mongodb';
import { z } from 'zod';
import { createHmac } from 'node:crypto';
import { type deadline, hash, nonce } from './access';
import { countUsage } from './usage';

export const source = z.string().regex(/^[a-z0-9_-]{1,48}$/i).default('direct');
export const campaign = z.strictObject({ source });
export const waitlist = z.strictObject({
  email: z.string().trim().toLowerCase().max(254).email(),
  language: z.enum(['en', 'de']).optional(),
  interest: z.string().trim().max(320).default(''),
  source,
});

const initialized = new WeakSet<Db>();

// Share a random key across instances for one purpose and time window.
export async function temporaryKey(db: Db, id: string, expires: Date, timeout?: ReturnType<typeof deadline>) {
  const keys = db.collection<{ _id: string; key: string; expires: Date }>('mcp_limits');
  const current = await keys.findOneAndUpdate(
    { _id: id }, { $setOnInsert: { key: nonce(), expires } },
    { upsert: true, returnDocument: 'after', ...timeout });
  return current?.key;
}

export function platformAddress(request: Pick<Request, 'headers'>) {
  return request.headers.get('x-vercel-forwarded-for') || request.headers.get('x-real-ip');
}

export async function limited(db: Db, request: Request, action: string, max: number) {
  if (!process.env.VERCEL) return false;
  const ip = platformAddress(request);
  if (!ip) return false;
  // All serverless instances share one short-lived blinding key per hour.
  // Never reuse an administrator credential or store a raw address.
  const bucket = hourBucket();
  const key = await temporaryKey(db, `ip-key/${bucket}`, new Date((bucket + 2) * 3600000));
  if (!key) return true;
  const identity = createHmac('sha256', key).update(ip).digest('hex');
  const over = await hourlyLimit(db, action, identity, max, bucket);
  if (over) await countUsage(db, `limited.${action}`);
  return over;
}

export const hourBucket = (now = Date.now()) => Math.floor(now / 3600000);

export async function limitCounters(db: Db, timeout?: ReturnType<typeof deadline>) {
  const counters = db.collection<{ _id: string; count: number; expires: Date; receipts?: string[] }>('mcp_limits');
  if (!initialized.has(db)) {
    await counters.createIndex({ expires: 1 }, { expireAfterSeconds: 0 }, timeout);
    initialized.add(db);
  }
  return counters;
}

export async function hourlyLimit(db: Db, action: string, identity: string, max: number, bucket = hourBucket()) {
  const counters = await limitCounters(db);
  const record = await counters.findOneAndUpdate(
    { _id: hash(`${action}/${bucket}/${identity}`) },
    { $inc: { count: 1 }, $setOnInsert: { expires: new Date(Date.now() + 7200000) } },
    { upsert: true, returnDocument: 'after' });
  return (record?.count ?? 0) > max;
}

// Reserve an inbox ID atomically with the count, including on different server
// instances. Retries can finish an interrupted write even after the fifth slot.
export async function reserveFeedback(db: Db, keyHash: string, hour: number, id: string, timeout: ReturnType<typeof deadline>) {
  const counters = await limitCounters(db, timeout);
  const count = { $ifNull: ['$count', 0] };
  const ids = { $ifNull: ['$receipts', []] };
  const take = { $and: [{ $lt: [count, 5] }, { $not: [{ $in: [id, ids] }] }] };
  const record = await counters.findOneAndUpdate({ _id: hash(`feedback/${hour}/${keyHash}`) }, [{ $set: {
    count: { $cond: [take, { $add: [count, 1] }, count] },
    receipts: { $cond: [take, { $concatArrays: [ids, [id]] }, ids] },
    expires: new Date((hour + 2) * 3600000),
  } }], { upsert: true, returnDocument: 'after', ...timeout });
  if (!record) throw new Error('No feedback reservation returned');
  return record.receipts?.includes(id);
}

export function count(db: Db, source: string, event: 'views' | 'checkouts' | 'visits', timeout?: ReturnType<typeof deadline>) {
  return db.collection<{ _id: string }>('mcp_funnel').updateOne(
    { _id: source }, { $inc: { [event]: 1 } }, { upsert: true, ...timeout });
}
