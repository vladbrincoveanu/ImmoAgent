import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import type { Db } from 'mongodb';
import { capacity, site } from '@/lib/site';

export const hash = (value: string) => createHash('sha256').update(value).digest('hex');
export const nonce = () => randomBytes(32).toString('base64url');
export const checkoutCookie = 'immo_checkout';
export const privateHeaders = { 'Cache-Control': 'private, no-store', 'X-Robots-Tag': 'noindex' };

export function error(status: number, message: string) {
  return Response.json({ error: message }, { status, headers: privateHeaders });
}

export function sameOrigin(req: Request) {
  const origin = req.headers.get('origin');
  if (!origin) return true; // Non-browser MCP clients.
  try {
    const url = new URL(origin);
    return origin === site || (url.host === req.headers.get('host') &&
      (url.protocol === 'https:' || ['localhost', '127.0.0.1'].includes(url.hostname)));
  } catch { return false; }
}

export function adminAllowed(req: Request) {
  const password = process.env.ADMIN_PASSWORD;
  if (!password) return false;
  return timingSafeEqual(Buffer.from(hash(req.headers.get('authorization') ?? '')),
    Buffer.from(hash(`Bearer ${password}`)));
}

export type Seat = {
  _id: number;
  reservation: string;
  state: 'reserved' | 'active' | 'suspended';
  source: string;
  created_at: Date;
  claim_hash?: string;
  checkout?: string;
  subscription?: string;
  customer?: string;
  paid_until?: Date;
  key_hash?: string;
  owner_hash?: string;
  last_used?: Date;
  calls?: number;
  window?: number;
  requests?: number;
};

export const seats = (db: Db) => db.collection<Seat>('mcp_seats');

export async function reserve(db: Db, source: string, claim: string) {
  // Mongo's unique _id constraint serializes competing checkouts for each spot.
  const occupied = new Set(await seats(db).distinct('_id'));
  for (let id = 1; id <= capacity; id++) {
    if (occupied.has(id)) continue;
    const seat: Seat = { _id: id, reservation: nonce(), created_at: new Date(),
      state: 'reserved', claim_hash: hash(claim), source };
    try {
      await seats(db).insertOne(seat);
      return seat;
    } catch (e) {
      if ((e as { code?: number }).code !== 11000) throw e;
    }
  }
  return null;
}

export function bearer(req: Request) {
  const match = /^Bearer (immo_mcp_[a-zA-Z0-9_-]{43})$/.exec(req.headers.get('authorization') ?? '');
  return match ? hash(match[1]) : null;
}

export async function authorize(db: Db, key_hash: string) {
  const window = Math.floor(Date.now() / 60000);
  const active = { key_hash, state: 'active' as const, paid_until: { $gt: new Date() } };
  const granted = await seats(db).updateOne({
    ...active, $or: [{ window: { $ne: window } }, { requests: { $lt: 60 } }],
  }, [{ $set: { window, last_used: '$$NOW',
    requests: { $cond: [{ $eq: ['$window', window] }, { $add: ['$requests', 1] }, 1] },
    calls: { $add: [{ $ifNull: ['$calls', 0] }, 1] } } }]);
  if (granted.matchedCount) return 200;
  return await seats(db).findOne(active, { projection: { _id: 1 } }) ? 429 : 401;
}
