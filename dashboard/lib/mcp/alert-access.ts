import type { NextRequest, NextResponse } from 'next/server';
import type { Db } from 'mongodb';
import { hash, nonce, sameOrigin, seats } from './access';

const cookie = 'immo_alerts';
const lifetime = 30 * 86400;
export const activeSeat = () => ({ state: 'active' as const, paid_until: { $gt: new Date() } });

// A device session cannot rotate MCP credentials or manage Stripe. Keep the
// last five sessions on the seat, so cancelling the seat revokes them together.
export function newAlertSession() {
  const token = nonce();
  const entry = { digest: hash(token), expires: new Date(Date.now() + lifetime * 1000) };
  return {
    push: { alert_sessions: { $each: [entry], $slice: -5 } },
    attach(res: NextResponse, req: NextRequest) {
      res.cookies.set(cookie, token, { httpOnly: true, sameSite: 'lax', path: '/',
        secure: process.env.VERCEL_ENV === 'production' || req.nextUrl.protocol === 'https:', maxAge: lifetime });
    },
  };
}

export function alertReservation(db: Db, req: NextRequest) {
  return sameOrigin(req) ? memberReservation(db, req.cookies) : null;
}

export function activeDevice(cookies: Pick<NextRequest['cookies'], 'get'>) {
  const token = cookies.get(cookie)?.value;
  if (!token) return null;
  // Match digest and expiry on the same device, even if another device is
  // still signed in. Never take a reservation or seat ID from the caller.
  return {
    ...activeSeat(), alert_sessions: { $elemMatch: { digest: hash(token), expires: { $gt: new Date() } } },
  };
}

export async function memberReservation(db: Db, cookies: Pick<NextRequest['cookies'], 'get'>) {
  const device = activeDevice(cookies);
  if (!device) return null;
  const seat = await seats(db).findOne(device, { projection: { reservation: 1 } });
  // Reservation is unique across reuse of the same numbered beta spot.
  return typeof seat?.reservation === 'string' && seat.reservation.length > 0 ? seat.reservation : null;
}

export async function endAlertSession(db: Db, req: NextRequest, res: NextResponse) {
  const token = req.cookies.get(cookie)?.value;
  if (token) await seats(db).updateOne({ 'alert_sessions.digest': hash(token) },
    { $pull: { alert_sessions: { digest: hash(token) } } });
  res.cookies.delete(cookie);
}
