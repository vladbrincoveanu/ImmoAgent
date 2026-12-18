import type { NextRequest, NextResponse } from 'next/server';
import type { Db, Document, ObjectId } from 'mongodb';
import { pendingAlertMail } from '@/lib/alert-mail';
import { MAX_SAVED_ALERTS } from '@/lib/coop-limits';
import { proName } from '@/lib/site';
import { error, hash, nonce, sameOrigin, seats } from './access';

const cookie = 'immo_alerts';
const lifetime = 30 * 86400;
export const alertsRequirePro = () => error(402, `Co-op alerts require ${proName}.`);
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

function activeDevice(cookies: Pick<NextRequest['cookies'], 'get'>) {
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

/** Resolve the HttpOnly device cookie against an active, paid mcp_seats record.
 * The returned operations are bound to that reservation for this request only.
 * An alert ID, MCP key or user-supplied reservation never grants access. */
export async function paidAlerts(db: Db, req: NextRequest) {
  if (!sameOrigin(req)) return null;
  const reservation = await memberReservation(db, req.cookies);
  if (!reservation) return null;
  const scope = { pro_reservation: reservation };
  const alerts = db.collection('alert_subscriptions');

  return {
    list(before: ObjectId | null, limit: number) {
      return alerts.find({ ...scope, ...(before && { _id: { $lt: before } }) })
        .sort({ _id: -1 }).limit(limit).toArray();
    },
    get(_id: ObjectId) {
      return alerts.findOne({ ...scope, _id });
    },
    remove(_id: ObjectId) {
      return alerts.deleteOne({ ...scope, _id });
    },
    queueProbe(_id: ObjectId) {
      // Do not reset a worker's claim or retries.
      return alerts.updateOne({
        ...scope, _id, confirmed: true, 'mail.probe.status': { $nin: ['pending', 'retrying', 'sending'] },
      }, { $set: { 'mail.probe': pendingAlertMail() } });
    },
    create(doc: Document & { _id: ObjectId }) {
      return db.client.withSession(session => session.withTransaction(async () => {
        // Count current rules, including pending confirmations. Deleting a rule
        // frees a slot. The seat write serializes concurrent creates at the cap.
        const count = await alerts.countDocuments(scope, { session, limit: MAX_SAVED_ALERTS });
        if (count >= MAX_SAVED_ALERTS) return 'full' as const;
        await alerts.insertOne({ ...doc, ...scope }, { session });

        // No alert or mail job becomes visible until commit. Revocation or a
        // competing create conflicts on this seat and retries the whole check.
        const device = activeDevice(req.cookies);
        const seat = device && await seats(db).updateOne(
          { ...device, reservation },
          { $inc: { alerts_created: 1 } },
          { session },
        );
        if (!seat?.matchedCount) {
          await session.abortTransaction();
          return 'inactive' as const;
        }
        return 'created' as const;
      }, { timeoutMS: 8000 }));
    },
  };
}

export async function endAlertSession(db: Db, req: NextRequest, res: NextResponse) {
  const token = req.cookies.get(cookie)?.value;
  if (token) await seats(db).updateOne({ 'alert_sessions.digest': hash(token) },
    { $pull: { alert_sessions: { digest: hash(token) } } });
  res.cookies.delete(cookie);
}
