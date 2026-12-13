import { NextRequest, NextResponse } from 'next/server';
import { getDb, ObjectId } from '@/lib/mongodb';
import crypto from 'crypto';
import { queueAlertMail, pendingAlertMail } from '@/lib/alert-mail';
import { sendMail, confirmationEmail } from '@/lib/mailer';
import { activeDevice, alertReservation } from '@/lib/mcp/alert-access';
import { error, privateHeaders, seats } from '@/lib/mcp/access';
import { site } from '@/lib/site';
import { MAX_CONTRIBUTION_EUR } from '@/lib/coop-limits';
import { isValidAlertEmail } from './email-validation';

export const dynamic = 'force-dynamic';

interface SubscribeBody {
  email?: string;
  saved_search_id?: string;
  params?: Record<string, string>;
  frequency?: 'instant' | 'daily' | 'weekly';
  /** The default is builder-direct. 'coop_private' additionally
   * requires the poller's private-transfer rubric (co-op marker AND handover
   * marker) — the keys alone are OR-ed and cannot express that. 'keyword' is the
   * same feed with no rubric. 'mygewo' watches builder-direct co-op rentals only. */
  kind?: 'listings' | 'coop_private' | 'keyword' | 'mygewo';
  /** Free-text match for coop_private alerts, tested against title, address and
   * the ad body by the poller. */
  keyword?: string;
  /** Telegram destination. Either this or an email is required — a co-op
   * Weitergabe is gone in hours, and email is often too slow to be the only
   * channel. */
  telegram_chat_id?: string;
  /** Free-text keys, OR semantics: any one hitting the title or the ad body
   * fires the alert. This is how a user lists synonyms for one thing, so
   * requiring all of them would let a single absent word disable the alert. */
  keywords?: string[];
  /** Numeric gates. Every field optional; an unset gate always passes, and a
   * listing value the source omitted never fails one. */
  filters?: {
    min_area?: number; max_area?: number;
    min_rooms?: number; max_rooms?: number;
    max_price?: number; max_contribution?: number; district?: string;
  };
}

const KEYWORD_MAX_LEN = 80;
const MAX_KEYWORDS = 10;
const FILTER_KEYS = [
  'min_area', 'max_area', 'min_rooms', 'max_rooms', 'max_price', 'max_contribution',
] as const;

/** Ignore blank fields, but never silently widen a search on invalid input. */
function cleanFilters(raw: Record<string, unknown> | undefined) {
  if (raw != null && (typeof raw !== 'object' || Array.isArray(raw))) return null;
  const out: Record<string, number | string> = {};
  if (typeof raw?.district === 'string' && /^1(0[1-9]|1[0-9]|2[0-3])0$/.test(raw.district)) {
    out.district = raw.district;
  }
  for (const key of FILTER_KEYS) {
    if (raw?.[key] == null || raw[key] === '') continue;
    const value = raw[key];
    if (typeof value !== 'number' && (typeof value !== 'string' || !value.trim())) return null;
    const v = Number(value);
    if (!Number.isFinite(v) || v < 0 || (key === 'max_contribution' && v > MAX_CONTRIBUTION_EUR)) return null;
    out[key] = v;
  }
  return out;
}

/** The alert's keys, capped in both count and length. Falls back to the legacy
 * scalar so an older client keeps working. */
function cleanKeywords(body: SubscribeBody): string[] {
  const list = Array.isArray(body.keywords)
    ? body.keywords
    : (body.keyword ? [body.keyword] : []);
  return list
    .map((k) => String(k).trim().slice(0, KEYWORD_MAX_LEN))
    .filter(Boolean)
    .slice(0, MAX_KEYWORDS);
}

/** A Telegram chat id is a signed integer (channels are negative, often -100…).
 * Rejecting @usernames on purpose: resolving one needs a bot API round trip, and
 * a silently unresolvable handle is an alert that never arrives. */
function isValidChatId(s: string): boolean {
  return /^-?\d{5,20}$/.test(s);
}

export async function POST(req: NextRequest) {
  const db = getDb();
  if (!db) return NextResponse.json({ error: 'Database unavailable' }, { status: 503 });
  const pro_reservation = await alertReservation(db, req);
  if (!pro_reservation) return error(402, 'Co-op alerts require ImmoScouter Pro.');
  let body: SubscribeBody = {};
  try { body = await req.json(); } catch { body = {}; }
  if (!body || typeof body !== 'object' ||
      (body.email != null && typeof body.email !== 'string') ||
      (body.telegram_chat_id != null && typeof body.telegram_chat_id !== 'string')) {
    return error(400, 'Invalid alert details.');
  }
  const email = (body.email ?? '').trim().toLowerCase();
  const telegramChatId = (body.telegram_chat_id ?? '').trim();
  const hasEmail = isValidAlertEmail(email);
  const hasTelegram = !!telegramChatId && isValidChatId(telegramChatId);

  if (telegramChatId && !hasTelegram) {
    return NextResponse.json({ error: 'Invalid Telegram chat id' }, { status: 400 });
  }
  // At least one reachable channel, or the alert is a record of nothing.
  if (!hasEmail && !hasTelegram) {
    return NextResponse.json(
      { error: 'Valid email or Telegram chat id required' }, { status: 400 });
  }
  if (email && !hasEmail) {
    return NextResponse.json({ error: 'Valid email required' }, { status: 400 });
  }

  const kind = body.kind ?? 'mygewo';
  if (!['listings', 'coop_private', 'keyword', 'mygewo'].includes(kind)) {
    return NextResponse.json({ error: 'Invalid kind' }, { status: 400 });
  }
  const keywords = cleanKeywords(body);
  const filters = cleanFilters(body.filters as Record<string, unknown> | undefined);
  if (!filters) return error(400, 'Check your filter values. The maximum upfront contribution is €1,000,000.');
  if (body.filters?.district && !filters.district) return error(400, 'Choose a Vienna district.');
  if ((filters.min_area != null && filters.max_area != null && filters.min_area > filters.max_area) ||
      (filters.min_rooms != null && filters.max_rooms != null && filters.min_rooms > filters.max_rooms)) {
    return error(400, 'Minimum size or rooms cannot exceed the maximum.');
  }
  const frequency = body.frequency ?? 'instant';
  if (!['instant', 'daily', 'weekly'].includes(frequency)) {
    return NextResponse.json({ error: 'Invalid frequency' }, { status: 400 });
  }

  const params = body.params ?? {};
  const confirmToken = crypto.randomBytes(24).toString('hex');
  const queued = hasEmail && queueAlertMail();
  const doc = {
    ...(queued && { mail: { confirmation: pendingAlertMail() } }),
    _id: new ObjectId(),
    pro_reservation,
    email: hasEmail ? email : null,
    telegram_chat_id: hasTelegram ? telegramChatId : null,
    kind,
    keywords,
    // The legacy scalar is kept in sync so a rollback to the previous poller
    // still matches on the primary key rather than silently matching everything.
    keyword: keywords[0] ?? '',
    filters,
    saved_search_id: body.saved_search_id ?? null,
    params,
    frequency,
    // `confirmed` is proof of email ownership, not delivery consent. A Telegram
    // chat id is a public routing value and this endpoint has no possession check,
    // so it must never self-confirm or authorize a shared channel owner.
    confirmed: false,
    confirm_token: confirmToken,
    created_at: new Date(),
  };
  try {
    const created = await db.client.withSession(session => session.withTransaction(async () => {
      // Neither the alert nor its mail job is visible until commit. A conditional
      // write on the seat conflicts with concurrent revocation, so MongoDB retries
      // with fresh membership and device expiry checks instead of a stale read.
      await db.collection('alert_subscriptions').insertOne(doc, { session });
      const device = activeDevice(req.cookies);
      const seat = device && await seats(db).updateOne(
        { ...device, reservation: pro_reservation },
        { $inc: { alerts_created: 1 } },
        { session },
      );
      if (!seat?.matchedCount) {
        await session.abortTransaction();
        return false;
      }
      return true;
    }, { timeoutMS: 8000 }));
    if (!created) return error(402, 'Co-op alerts require ImmoScouter Pro.');
  } catch {
    return error(503, 'Could not confirm the save. Check your alerts before trying again.');
  }

  // Keep external sends outside the retryable transaction.
  const appUrl = process.env.VERCEL_ENV === 'production' ? site : process.env.NEXT_PUBLIC_APP_URL
    ?? (process.env.VERCEL_URL
      ? `https://${process.env.VERCEL_URL}`
      : 'http://localhost:3000');
  const confirmUrl = `${appUrl}/api/saved-searches/confirm?token=${confirmToken}`;
  const sent = hasEmail && !queued && (await sendMail({
    to: email,
    subject: 'Confirm your ImmoScouter co-op alert',
    html: confirmationEmail(email, params, confirmUrl),
  })).ok;

  let message = 'Subscription saved. Email confirmation could not be sent. Please contact support.';
  if (!hasEmail) message = 'Subscription active — alerts will arrive on Telegram.';
  else if (queued) message = 'Confirmation email queued. Follow the link in your inbox to activate email alerts.';
  else if (sent) message = 'Subscription created. Check your inbox to confirm.';

  return NextResponse.json({
    ok: true,
    subscription_id: doc._id.toString(),
    email: doc.email,
    telegram_chat_id: doc.telegram_chat_id,
    kind,
    keywords,
    filters,
    frequency,
    confirmed: doc.confirmed,
    email_sent: sent,
    email_queued: queued,
    message,
  }, { status: 201, headers: privateHeaders });
}

const PAGE_SIZE = 20;

export async function GET(req: NextRequest) {
  const db = getDb();
  if (!db) return error(503, 'Database unavailable');
  const pro_reservation = await alertReservation(db, req);
  if (!pro_reservation) return error(402, 'Co-op alerts require ImmoScouter Pro.');
  const cursor = req.nextUrl.searchParams.get('cursor');
  if (cursor !== null && !ObjectId.isValid(cursor)) return error(400, 'Invalid alert cursor.');
  const items = await db.collection('alert_subscriptions')
    .find({ pro_reservation, ...(cursor && { _id: { $lt: new ObjectId(cursor) } }) })
    .sort({ _id: -1 })
    .limit(PAGE_SIZE + 1)
    .toArray();
  const page = items.slice(0, PAGE_SIZE);
  const next_cursor = items.length > PAGE_SIZE ? page[PAGE_SIZE - 1]._id.toString() : null;
  return NextResponse.json({ next_cursor, items: page.map((s) => ({
    _id: s._id.toString(),
    email: s.email ?? null,
    telegram_chat_id: s.telegram_chat_id ?? null,
    kind: s.kind ?? 'listings',
    // Older records only have the scalar; surface it as a one-element list so
    // the page has a single shape to render.
    keywords: Array.isArray(s.keywords) && s.keywords.length
      ? s.keywords
      : (s.keyword ? [s.keyword] : []),
    keyword: s.keyword ?? null,
    filters: s.filters ?? null,
    confirmed: !!s.confirmed,
    confirmation_status: s.confirmed ? null : s.mail?.confirmation?.status ?? null,
    frequency: s.frequency,
    params: s.params,
    created_at: s.created_at,
  })) }, { headers: privateHeaders });
}

export async function DELETE(req: NextRequest) {
  const db = getDb();
  if (!db) return NextResponse.json({ error: 'Database unavailable' }, { status: 503 });
  const pro_reservation = await alertReservation(db, req);
  if (!pro_reservation) return error(402, 'Co-op alerts require ImmoScouter Pro.');
  const id = req.nextUrl.searchParams.get('id') ?? '';
  if (!ObjectId.isValid(id)) {
    return NextResponse.json({ error: 'Invalid id' }, { status: 400 });
  }
  const result = await db.collection('alert_subscriptions').deleteOne({
    _id: new ObjectId(id),
    pro_reservation,
  });
  if (result.deletedCount === 0) {
    return NextResponse.json({ error: 'Not found' }, { status: 404 });
  }
  const res = NextResponse.json({ ok: true });
  return res;
}
