import type { Db } from 'mongodb';
import { z } from 'zod';
import { createHmac } from 'node:crypto';
import { hash, nonce } from './access';

export const source = z.string().regex(/^[a-z0-9_-]{1,48}$/i).default('direct');
export const campaign = z.strictObject({ source });
export const waitlist = z.strictObject({
  email: z.string().trim().toLowerCase().max(254).email(),
  language: z.enum(['en', 'de']).optional(),
  interest: z.string().trim().max(320).default(''),
  source,
});

const initialized = new WeakSet<Db>();

// Use the trusted platform address only for short-lived abuse limits. Store no raw IPs.
export async function limited(db: Db, request: Request, action: string, max: number) {
  if (!process.env.VERCEL) return false;
  const ip = request.headers.get('x-vercel-forwarded-for') || request.headers.get('x-real-ip');
  if (!ip) return false;
  // All serverless instances share one short-lived blinding key per hour.
  // Never reuse an administrator credential or store a raw address.
  const bucket = hourBucket();
  const keys = db.collection<{ _id: string; key: string; expires: Date }>('mcp_limits');
  const current = await keys.findOneAndUpdate(
    { _id: `ip-key/${bucket}` },
    { $setOnInsert: { key: nonce(), expires: new Date((bucket + 2) * 3600000) } },
    { upsert: true, returnDocument: 'after' });
  if (!current) return true;
  const identity = createHmac('sha256', current.key).update(ip).digest('hex');
  return hourlyLimit(db, action, identity, max, bucket);
}

export const hourBucket = (now = Date.now()) => Math.floor(now / 3600000);

export async function hourlyLimit(db: Db, action: string, identity: string, max: number, bucket = hourBucket()) {
  const counters = db.collection<{ _id: string; count: number; expires: Date }>('mcp_limits');
  if (!initialized.has(db)) {
    await counters.createIndex({ expires: 1 }, { expireAfterSeconds: 0 });
    initialized.add(db);
  }
  const record = await counters.findOneAndUpdate(
    { _id: hash(`${action}/${bucket}/${identity}`) },
    { $inc: { count: 1 }, $setOnInsert: { expires: new Date(Date.now() + 7200000) } },
    { upsert: true, returnDocument: 'after' });
  return (record?.count ?? 0) > max;
}

export function count(db: Db, source: string, event: 'views' | 'checkouts') {
  return db.collection<{ _id: string }>('mcp_funnel').updateOne(
    { _id: source }, { $inc: { [event]: 1 } }, { upsert: true });
}
