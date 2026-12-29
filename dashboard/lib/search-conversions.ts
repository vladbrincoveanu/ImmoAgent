import { createHmac } from 'node:crypto';
import type { Db } from 'mongodb';
import type { NextRequest } from 'next/server';
import { z } from 'zod';
import { accounts, sessionFilter } from './user';
import { deadline, hash, nonce } from './mcp/access';
import { count, limitCounters, limited, platformAddress, source as sourceName, temporaryKey } from './mcp/demand';
import { channels, listingLabels, operatorSource, publicPagePath, type Channel } from './search-entry';
import { allowsPosthog, capture, startAnalytics, type AnalyticsVisit, type AnalyticsEvent } from './posthog';

export const searchEvent = z.strictObject({
  event: z.literal('visit'), pageKey: z.uuidv4(),
  path: z.string().refine(value => listingLabels.has(value) || publicPagePath(value) === value),
  channel: z.enum(channels), source: sourceName, // Older open tabs send no source.
}).or(z.strictObject({ event: z.literal('provider'), pageKey: z.uuidv4() }));

type Entry = z.input<typeof searchEvent>;
type Action = Entry | { event: 'waitlist' } | { event: 'checkout'; reservation: string };
type Group = { day: string; path: string; channel: Channel; placement?: string };
type Visit = { _id: string; expires: Date; group: Group; pages?: string[]; provider?: boolean; waitlist?: boolean; checkout?: string; analytics?: AnalyticsVisit };
type Totals = Group & { _id: string; visits: number; provider?: number; waitlist?: number; checkout?: number; paid?: number };
const vienna = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Vienna' });
const viennaHour = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Vienna', hour: '2-digit', hourCycle: 'h23' });
const oneDay = 86_400_000;
const totals = (db: Db) => db.collection<Totals>('search_days');
const groupId = (g: Group) => g.day + '/' + g.channel + g.path + (g.placement ? '|' + g.placement : '');
const orderId = (reservation: string) => 'search-order/' + hash(reservation);

// Use only the platform's address. Local Playwright uses its own Mongo instance.
export function visitor(req: NextRequest, source = '') {
  const agent = req.headers.get('user-agent') || '';
  const local = !process.env.VERCEL && /^mongodb:\/\/(localhost|127\.0\.0\.1)(:\d+)?(\/|$)/.test(process.env.MONGODB_URI || '');
  if (!local && (process.env.VERCEL_ENV !== 'production' || !agent ||
    /bot|spider|crawl|headless|lighthouse|prerender|preview|curl|wget|python-requests/i.test(agent))) return null;
  if (operatorSource.test(source) || req.headers.get('sec-gpc') === '1' || req.headers.get('dnt') === '1') return null;
  const address = local ? 'localhost' : platformAddress(req);
  return address ? { address, agent } : null;
}

type Timeout = ReturnType<typeof deadline>;

// A slow measurement must not hold up key delivery, checkout or waitlist responses.
// Pass the same signal through Mongo retries and also bound the caller's wait for commit.
export async function measure(work: (timeout: Timeout) => Promise<unknown>) {
  const timeout = deadline(1500);
  const expired = new Promise<void>(resolve => timeout.signal.addEventListener('abort', () => resolve(), { once: true }));
  await Promise.race([work(timeout), expired]).catch(() => {});
}

export async function recordConversion(db: Db, req: NextRequest, action: Action,
  { source = '', now = new Date(), timeout = deadline(3000) }: { source?: string; now?: Date; timeout?: Timeout } = {}) {
  const identity = visitor(req, source);
  if (!identity) return;
  if ('pageKey' in action && await limited(db, req, 'search-visit', 120)) return;
  const active = sessionFilter(req.cookies);
  if (active && await accounts(db).findOne({ ...active, admin: true }, { projection: { _id: 1 }, ...timeout })) return;
  const day = vienna.format(now);
  // At 00:00 UTC Vienna is one or two hours ahead. Its DST switch occurs later.
  const utc = Date.parse(day) + oneDay;
  const end = new Date(utc - Number(viennaHour.format(utc)) * 3600000);
  await limitCounters(db, timeout); // Shared TTL index. Verify expiry on read too, before Mongo sweeps.
  const key = await temporaryKey(db, 'search-key/' + day, end, timeout);
  if (!key) return;
  const digest = createHmac('sha256', key).update(identity.address + '\n' + identity.agent).digest('hex');
  const visits = db.collection<Visit>('mcp_limits');
  const _id = 'search-visit/' + day + '/' + digest;
  const expires = new Date(Math.min(now.getTime() + 30 * 60_000, end.getTime()));

  // Only an observed landing starts a visit. Keep short-lived page digests
  // so an older tab cannot contribute clicks to a newer visit.
  const consent = allowsPosthog(req);
  const result = await db.client.withSession(session => session.withTransaction(async () => {
    timeout.signal.throwIfAborted();
    const options = { session, ...timeout };
    const current = await visits.findOne({ _id, expires: { $gt: now } }, options);
    let visit = current;
    if (!visit) {
      if (action.event !== 'visit') return;
      const placement = action.channel === 'campaign' && source && source !== 'campaign' && source !== 'direct'
        ? source.toLowerCase() : undefined;
      visit = { _id, expires, group: { day, path: action.path, channel: action.channel, ...(placement && { placement }) } };
    }
    const events: AnalyticsEvent[] = [];
    if (!consent) delete visit.analytics;
    if (action.event === 'visit') {
      const page = hash(action.pageKey);
      if (visit.pages?.includes(page)) return;
      visit.pages = [...(visit.pages ?? []), page].slice(-120);
      if (consent && action.path !== '/legal') {
        if (!visit.analytics) {
          visit.analytics = startAnalytics(action.path, action.channel, source);
          events.push('visit_started');
        }
        events.push('page_viewed');
      }
    }
    if (action.event === 'provider' && !visit.pages?.includes(hash(action.pageKey))) return;
    visit.expires = expires;
    const increments: Record<string, number> = current ? {} : { visits: 1 };
    if ((action.event === 'provider' || action.event === 'waitlist') && !visit[action.event]) {
      visit[action.event] = true;
      increments[action.event] = 1;
      events.push(action.event === 'provider' ? 'provider_clicked' : 'waitlist_joined');
    }
    if (action.event === 'checkout') {
      // Multiple reservations in one visit share a single, consumable payment credit.
      const until = new Date(now.getTime() + oneDay);
      if (!visit.checkout) {
        visit.checkout = 'search-credit/' + nonce();
        increments.checkout = 1;
        events.push('checkout_started');
        await visits.insertOne({ _id: visit.checkout, group: visit.group, expires: until }, options);
      }
      await db.collection<{ _id: string; credit: string; expires: Date }>('mcp_limits').updateOne(
        { _id: orderId(action.reservation) }, { $setOnInsert: { credit: visit.checkout, expires: until } },
        { ...options, upsert: true });
    }
    await visits.replaceOne({ _id }, visit, { ...options, upsert: true });
    if (!current && source) await count(db, source, 'visits', options);
    if (Object.keys(increments).length) {
      await totals(db).updateOne({ _id: groupId(visit.group) },
        { $setOnInsert: visit.group, $inc: increments }, { ...options, upsert: true });
    }
    timeout.signal.throwIfAborted();
    if (visit.analytics && events.length) return { analytics: visit.analytics, events };
  }, { maxCommitTimeMS: timeout.maxTimeMS }));
  if (result) capture(result.analytics, result.events, now, action.event === 'visit' ? action.path : undefined);
}

// Only called after Stripe verification and a matching seat. No user or Stripe
// identifier is written to the aggregate. Retries cannot consume a credit twice.
export async function recordFirstPayment(db: Db, reservation: string, timeout: Timeout) {
  const now = new Date();
  const orders = db.collection<{ _id: string; credit: string; expires: Date }>('mcp_limits');
  const order = await orders.findOne({ _id: orderId(reservation), expires: { $gt: now } }, timeout);
  if (!order) return;
  await db.client.withSession(session => session.withTransaction(async () => {
    timeout.signal.throwIfAborted();
    const options = { session, ...timeout };
    const receipt = await db.collection<Visit>('mcp_limits').findOneAndDelete(
      { _id: order.credit, expires: { $gt: now } }, options);
    if (receipt) await totals(db).updateOne({ _id: groupId(receipt.group) }, { $inc: { paid: 1 } }, options);
    await orders.deleteOne({ _id: order._id }, options);
    timeout.signal.throwIfAborted();
  }, { maxCommitTimeMS: timeout.maxTimeMS }));
}

export async function conversionReport(db: Db, now = new Date()) {
  const today = vienna.format(now);
  const start = Date.parse(today);
  const date = (offset: number) => new Date(start + offset * oneDay).toISOString().slice(0, 10);
  const days = await totals(db).find({
    _id: { $gte: date(-56), $lt: date(1) },
  }, { projection: { _id: 0 } }).toArray();
  return days.map(({ day, path, channel, placement, visits, provider = 0, waitlist = 0, checkout = 0, paid = 0 }) => ({
    daysAgo: (start - Date.parse(day)) / oneDay, path, channel, placement, visits, provider, waitlist, checkout, paid,
  }));
}
