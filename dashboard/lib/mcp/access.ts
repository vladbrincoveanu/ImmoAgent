import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import type { Db } from 'mongodb';
import { capacity, site } from '@/lib/site';
import { countUsage } from './usage';

export const hash = (value: string) => createHash('sha256').update(value).digest('hex');
export const nonce = () => randomBytes(32).toString('base64url');
export const checkoutCookie = 'immo_checkout';
export const privateHeaders = { 'Cache-Control': 'private, no-store', 'X-Robots-Tag': 'noindex' };

// The driver ignores timeoutMS. Bound both server execution and the client's
// wait for a connection or response, including cursor iteration.
export const deadline = (ms: number) => ({ maxTimeMS: ms, signal: AbortSignal.timeout(ms) });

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
  return matchesSecret(req.headers.get('authorization'), password && `Bearer ${password}`);
}

export function matchesSecret(value: string | null, secret: string | undefined) {
  if (!secret) return false;
  const expected = Buffer.from(secret);
  const supplied = Buffer.from(value ?? '');
  // Always compare the full expected width, including for a short or missing header.
  const candidate = Buffer.alloc(expected.length);
  supplied.copy(candidate);
  return timingSafeEqual(candidate, expected) && supplied.length === expected.length;
}

export type Seat = {
  notice_in_contract?: boolean;
  _id: number;
  account_id?: string;
  // Offline grant bound to the profile, never to the seat number or key alone.
  derstandard_account_id?: string;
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
  key_mail?: { status: 'pending' } | { status: 'sending'; lease: string; until: Date }
    | { status: 'queued'; payload: string; attempts: number; due: Date; lease?: string }
    | { status: 'sent'; sent_at: Date };
  owner_hash?: string;
  alert_sessions?: { digest: string; expires: Date }[];
  alerts_created?: number;
  last_used?: Date;
  calls?: number;
  window?: number;
  requests?: number;
};

const seatCollection = 'mcp_seats';
export const seats = (db: Db) => db.collection<Seat>(seatCollection);

// Checkout allocates 1..capacity. Seats 0, -1, -2 ... are provisioned offline, each for one
// Google profile, independently of Stripe and the operator's MCP read key.
export const profileSeat = (account_id: string) => ({ _id: { $lte: 0 }, account_id });
export const customerSeats = { _id: { $not: { $lte: 0 } } };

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
  const match = /^Bearer (immo_mcp_(owner_)?[a-zA-Z0-9_-]{43})$/.exec(req.headers.get('authorization') ?? '');
  return match ? { owner: !!match[2], key_hash: hash(match[1]) } : null;
}

type AccessRecord = Pick<Seat, 'key_hash' | 'state' | 'paid_until' | 'window' | 'requests' | 'account_id' | 'derstandard_account_id'> & {
  _id: number | string;
  market_sessions?: { digest: string; expires: Date; key_hash: string }[];
};

export const mcpKeys = (db: Db, owner: boolean) =>
  db.collection<AccessRecord>(owner ? 'mcp_owner_keys' : seatCollection);

export async function authorize(db: Db, { owner, key_hash }: { owner: boolean; key_hash: string }, via: 'mcp' | 'market' | 'feedback' = 'mcp') {
  const minute = 60_000;
  const window = Math.floor(Date.now() / minute);
  // The separate owner record is provisioned offline. Both key types must
  // match a stored digest atomically and share the same per-key rate limit.
  const keys = mcpKeys(db, owner);
  const active = owner
    ? { _id: 'owner', key_hash }
    : { key_hash, state: 'active' as const, paid_until: { $gt: new Date() } };
  const options = deadline(5000);
  const granted = await keys.findOneAndUpdate({
    // A delayed request from the previous minute must never reset a newer window.
    ...active, $or: [{ window: { $exists: false } }, { window: { $lt: window } }, { window, requests: { $lt: 60 } }],
  }, [{ $set: {
    window, requests: { $cond: [{ $eq: ['$window', window] }, { $add: ['$requests', 1] }, 1] },
    // The demand report counts connected MCP clients. Direct HTTP calls only consume quota.
    ...(via === 'mcp' && { last_used: '$$NOW', calls: { $add: [{ $ifNull: ['$calls', 0] }, 1] } }),
  } }], { ...options, projection: { _id: 1, account_id: 1, derstandard_account_id: 1 } });
  if (granted) {
    const includeDerStandard = via === 'mcp' && !owner && typeof granted._id === 'number' && granted._id <= 0 &&
      typeof granted.account_id === 'string' && /^acct_[a-f0-9]{64}$/.test(granted.account_id) &&
      granted.account_id === granted.derstandard_account_id;
    return { status: 200, includeDerStandard } as const;
  }
  if (!await keys.findOne(active, { projection: { _id: 1 }, ...options })) return { status: 401 } as const;
  await countUsage(db, 'limited.pro-key');
  return { status: 429, retryAt: (window + 1) * minute } as const;
}
