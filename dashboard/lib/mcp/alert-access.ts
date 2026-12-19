import type { NextRequest, NextResponse } from 'next/server';
import type { Db, Document, ObjectId } from 'mongodb';
import { pendingAlertMail } from '@/lib/alert-mail';
import { MAX_SAVED_ALERTS } from '@/lib/coop-limits';
import { proName } from '@/lib/site';
import { currentAccount, lockProfile, type Account } from '@/lib/user';
import { customerSeats, error, hash, nonce, profileSeat, sameOrigin, seats } from './access';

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
    ...customerSeats, ...activeSeat(), alert_sessions: { $elemMatch: { digest: hash(token), expires: { $gt: new Date() } } },
  };
}

export async function profileMembership(db: Db, account: Account | null) {
  if (!account) return null;
  const seat = await seats(db).findOne({ ...profileSeat(account._id), ...activeSeat() },
    { projection: { reservation: 1, key_hash: 1 } });
  if (typeof seat?.reservation !== 'string' || !seat.reservation) return null;
  return { reservation: seat.reservation, accountId: account._id, hasKey: !!seat.key_hash };
}

// Prefer the verified profile to an unrelated device key on a shared browser.
// Never copy a Google grant into a cookie that survives profile sign-out.
export async function membership(db: Db, cookies: Pick<NextRequest['cookies'], 'get'>, account?: Account | null) {
  const profile = await profileMembership(db, account === undefined ? await currentAccount(db, cookies) : account);
  if (profile) return profile;
  const device = activeDevice(cookies);
  if (!device) return null;
  const seat = await seats(db).findOne(device, { projection: { reservation: 1 } });
  // Reservation is unique across reuse of the same numbered beta spot.
  return typeof seat?.reservation === 'string' && seat.reservation ? { reservation: seat.reservation, accountId: null } : null;
}

/** The returned operations are bound to the active reservation for this request only.
 * An alert ID, MCP key or user-supplied reservation never grants access. */
export async function paidAlerts(db: Db, req: NextRequest) {
  if (!sameOrigin(req)) return null;
  const member = await membership(db, req.cookies);
  if (!member) return null;
  const { reservation, accountId } = member;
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
        const access = accountId
          ? await lockProfile(db, req.cookies, accountId, { session }) && { ...profileSeat(accountId), ...activeSeat() }
          : activeDevice(req.cookies);
        const seat = access && await seats(db).updateOne(
          { ...access, reservation },
          { $inc: { alerts_created: 1 } },
          { session },
        );
        if (!seat || !seat.matchedCount) {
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
