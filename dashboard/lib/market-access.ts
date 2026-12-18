import { proName } from '@/lib/site';
import { NextResponse, type NextRequest } from 'next/server';
import type { Db } from 'mongodb';
import { getDb } from './mongodb';
import { authorize, bearer, error, hash, mcpKeys, nonce, privateHeaders, sameOrigin } from './mcp/access';
import { activeSeat, memberReservation } from './mcp/alert-access';
import { limited } from './mcp/demand';

// The page and the API do not share a URL prefix. Scope the same device
// session to those two paths without sending it on unrelated requests.
const sessionCookies = {
  page: { name: 'immo_market', path: '/dashboard/taken' },
  report: { name: 'immo_market_report', path: '/api/stats/market' },
};
type Pass = { _id: string; expires_at: Date; sessions?: string[] };
const passes = (db: Db) => db.collection<Pass>('market_passes');
type Cookies = Pick<NextRequest['cookies'], 'get'>;
const isMcpSession = (token: string) => token.startsWith('owner.') || token.startsWith('member.');

// The prefix selects a store, never a permission. Check the digest, expiry
// and current key on every read so a rotation invalidates existing sessions.
async function marketSession(db: Db, token?: string) {
  if (!token) return null;
  if (!isMcpSession(token)) {
    const pass = await passes(db).findOne(
      { sessions: hash(token), expires_at: { $gt: new Date() } }, { projection: { _id: 1 } },
    );
    return pass ? 'pass' as const : null;
  }
  const owner = token.startsWith('owner.');
  const record = await mcpKeys(db, owner).findOne({
    ...(owner ? { _id: 'owner' } : activeSeat()),
    market_sessions: { $elemMatch: { digest: hash(token), expires: { $gt: new Date() } } },
  }, { projection: { key_hash: 1, 'market_sessions.$': 1 } });
  if (!record?.key_hash || record.key_hash !== record.market_sessions?.[0]?.key_hash) return null;
  return { owner, key_hash: record.key_hash };
}

export async function canReadReport(db: Db, cookies: Cookies) {
  return !!await memberReservation(db, cookies) || !!await marketSession(db, cookies.get(sessionCookies.page.name)?.value);
}

function attachSession(request: NextRequest, token: string, expires: Date) {
  const response = NextResponse.json({ ok: true }, { headers: privateHeaders });
  for (const { name, path } of Object.values(sessionCookies)) {
    response.cookies.set(name, token, {
      httpOnly: true, sameSite: 'lax', path, expires,
      secure: process.env.VERCEL_ENV === 'production' || request.nextUrl.protocol === 'https:',
    });
  }
  return response;
}

export async function openMarketSession(request: NextRequest) {
  if (!sameOrigin(request)) return error(403, 'Invalid origin');
  const key = bearer(request);
  const passKey = /^Bearer (immo_market_[a-zA-Z0-9_-]{43})$/.exec(request.headers.get('authorization') ?? '')?.[1];
  if (!key && !passKey) return error(401, 'Enter your complete Market key or MCP key.');
  try {
    const db = getDb();
    if (!db) return error(503, 'Database unavailable');
    if (await limited(db, request, 'market-pass', 20)) return error(429, 'Too many sign-in attempts. Please try again later.');
    if (key) {
      const { status } = await authorize(db, key, 'market');
      if (status !== 200) return error(status, status === 429 ? 'Retry next minute.' : 'Invalid or expired MCP key.');
      const token = (key.owner ? 'owner.' : 'member.') + nonce();
      const entry = { digest: hash(token), expires: new Date(Date.now() + 7 * 86400000), key_hash: key.key_hash };
      const result = await mcpKeys(db, key.owner).updateOne({
        ...(key.owner ? { _id: 'owner' } : activeSeat()), key_hash: key.key_hash,
      }, { $push: { market_sessions: { $each: [entry], $slice: -5 } } });
      if (!result.matchedCount) return error(401, 'Invalid or expired MCP key.');
      return attachSession(request, token, entry.expires);
    }
    const token = nonce();
    const pass = await passes(db).findOneAndUpdate(
      { _id: hash(passKey!), expires_at: { $gt: new Date() } },
      { $push: { sessions: { $each: [hash(token)], $slice: -5 } } },
      { projection: { expires_at: 1 } },
    );
    if (!pass) return error(401, 'This Market key is invalid or expired.');
    return attachSession(request, token, pass.expires_at);
  } catch {
    return error(503, 'Could not verify the key. Try again.');
  }
}

export async function endMarketSession(request: NextRequest) {
  if (!sameOrigin(request)) return error(403, 'Invalid origin');
  const token = request.cookies.get(sessionCookies.report.name)?.value;
  if (token) {
    const db = getDb();
    if (!db) return error(503, 'Database unavailable');
    const digest = hash(token);
    if (isMcpSession(token)) {
      await mcpKeys(db, token.startsWith('owner.')).updateOne(
        { 'market_sessions.digest': digest }, { $pull: { market_sessions: { digest } } },
      );
    } else {
      await passes(db).updateOne({ sessions: digest }, { $pull: { sessions: digest } });
    }
  }
  const response = NextResponse.json({ ok: true }, { headers: privateHeaders });
  for (const cookie of Object.values(sessionCookies)) response.cookies.delete(cookie);
  return response;
}

export async function marketAccess(request: NextRequest, scope: 'history' | 'report' = 'history') {
  if (!sameOrigin(request)) return error(403, 'Invalid origin');
  try {
    const db = getDb();
    if (!db) return error(503, 'Database unavailable');
    if (await memberReservation(db, request.cookies)) return db;
    if (scope === 'report') {
      const session = await marketSession(db, request.cookies.get(sessionCookies.report.name)?.value);
      if (session === 'pass') return db;
      if (session) {
        const { status } = await authorize(db, session, 'market');
        if (status === 200) return db;
        if (status === 429) return error(429, 'Retry next minute.');
      }
    }
    return error(402, `Market history requires ${proName}.`);
  } catch {
    return error(503, 'Could not verify Pro access.');
  }
}
