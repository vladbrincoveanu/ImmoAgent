import { NextResponse, type NextRequest } from 'next/server';
import type { Db } from 'mongodb';
import { getDb } from './mongodb';
import { error, hash, nonce, privateHeaders, sameOrigin } from './mcp/access';
import { memberReservation } from './mcp/alert-access';

const cookie = 'immo_market';
type Pass = { _id: string; expires_at: Date; sessions?: string[] };
const passes = (db: Db) => db.collection<Pass>('market_passes');

// Only the dashboard and its aggregate report accept temporary access.
// The TTL index is housekeeping. Enforce expiry on every read and sign-in.
export async function canReadReport(db: Db, cookies: Pick<NextRequest['cookies'], 'get'>) {
  if (await memberReservation(db, cookies)) return true;
  const token = cookies.get(cookie)?.value;
  return !!token && !!await passes(db).findOne(
    { sessions: hash(token), expires_at: { $gt: new Date() } }, { projection: { _id: 1 } },
  );
}

export async function openMarketPass(request: NextRequest) {
  if (!sameOrigin(request)) return error(403, 'Invalid origin');
  const key = /^Bearer (immo_market_[a-zA-Z0-9_-]{43})$/.exec(request.headers.get('authorization') ?? '')?.[1];
  if (!key) return error(401, 'Enter your complete Market key.');
  try {
    const db = getDb();
    if (!db) return error(503, 'Database unavailable');
    const token = nonce();
    const pass = await passes(db).findOneAndUpdate(
      { _id: hash(key), expires_at: { $gt: new Date() } },
      { $push: { sessions: { $each: [hash(token)], $slice: -5 } } },
      { projection: { expires_at: 1 } },
    );
    if (!pass) return error(401, 'This Market key is invalid or expired.');
    const response = NextResponse.json({ ok: true }, { headers: privateHeaders });
    response.cookies.set(cookie, token, {
      httpOnly: true, sameSite: 'lax', path: '/', expires: pass.expires_at,
      secure: process.env.VERCEL_ENV === 'production' || request.nextUrl.protocol === 'https:',
    });
    return response;
  } catch {
    return error(503, 'Could not verify the Market key. Try again.');
  }
}

export async function marketAccess(request: NextRequest, scope: 'history' | 'report' = 'history') {
  if (!sameOrigin(request)) return error(403, 'Invalid origin');
  try {
    const db = getDb();
    if (!db) return error(503, 'Database unavailable');
    const allowed = scope === 'report' ? await canReadReport(db, request.cookies) : await memberReservation(db, request.cookies);
    if (!allowed) return error(402, 'Market history requires ImmoScouter Pro.');
    return db;
  } catch {
    return error(503, 'Could not verify Pro access.');
  }
}
