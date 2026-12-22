import { NextRequest, NextResponse } from 'next/server';
import { getDb, ObjectId } from '@/lib/mongodb';
import crypto from 'crypto';
import { queueAlertMail, pendingAlertMail } from '@/lib/alert-mail';
import { sendMail, confirmationEmail } from '@/lib/mailer';
import { alertsRequirePro, paidAlerts } from '@/lib/mcp/alert-access';
import { createFreeAlert, freeKinds } from '@/lib/free-alert';
import { error, privateHeaders, sameOrigin } from '@/lib/mcp/access';
import { limited } from '@/lib/mcp/demand';
import { brand, site } from '@/lib/site';
import { MAX_CONTRIBUTION_EUR, MAX_SAVED_ALERTS } from '@/lib/coop-limits';
import { choices, groups, type AlertFilters } from '@/lib/coop-alert';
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
  filters?: AlertFilters;
  /** Language of the free confirmation email. */
  language?: 'de' | 'en';
}

const KEYWORD_MAX_LEN = 80;
const MAX_KEYWORDS = 10;
const FILTER_KEYS = [
  'min_area', 'max_area', 'min_rooms', 'max_rooms', 'max_price', 'max_contribution',
] as const;

/** Ignore blank fields, but never silently widen a search on invalid input. */
function cleanFilters(raw: Record<string, unknown> | undefined) {
  if (raw != null && (typeof raw !== 'object' || Array.isArray(raw))) return null;
  const out: AlertFilters & { ranges?: Record<string, { min?: number; max?: number }[]> } = {};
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
  for (const key of ['q', 'bautraeger'] as const) {
    const value = raw?.[key];
    if (value == null) continue;
    if (typeof value !== 'string' || value.length > 100 || !value.trim()) return null;
    out[key] = value.trim();
  }
  if (raw?.rounded_rooms === true) out.rounded_rooms = true;
  if (raw?.strict_budget === true && (out.max_price != null || out.max_contribution != null)) out.strict_budget = true;
  // Compile ranges here from the same bucket definitions as /coop. Never
  // accept field names or range operators supplied by a caller.
  const fields = { rooms: 'rooms', area: 'area_m2', rent: 'price_total', capital: 'own_funds' };
  for (const key of groups) {
    const values = raw?.[key];
    if (values == null) continue;
    if (!Array.isArray(values) || !values.length || values.length > choices[key].length ||
        values.some(value => !choices[key].some(item => item.value === value))) return null;
    out[key] = [...new Set<string>(values)];
    if (key !== 'feature') {
      out.ranges ??= {};
      out.ranges[fields[key]] = choices[key].filter(item => values.includes(item.value))
        .map(({ min, max }) => ({ ...(min != null && { min }), ...(max != null && { max }) }));
    }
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
  const alerts = await paidAlerts(db, req);
  if (!alerts && !sameOrigin(req)) return alertsRequirePro();
  let body: SubscribeBody = {};
  try { body = await req.json(); } catch { body = {}; }
  if (!body || typeof body !== 'object' ||
      (body.email != null && typeof body.email !== 'string') ||
      (body.telegram_chat_id != null && typeof body.telegram_chat_id !== 'string')) {
    return error(400, 'Invalid alert details.');
  }
  // One confirmed email search is free. Telegram and the broader feeds are Pro.
  if (!alerts && (body.telegram_chat_id || !freeKinds.includes(body.kind ?? 'mygewo'))) return alertsRequirePro();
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

  // The direct confirmation prints these, so a visitor must not choose the text.
  const params = alerts ? body.params ?? {} : {};
  const confirmToken = crypto.randomBytes(24).toString('hex');
  const queued = hasEmail && queueAlertMail();
  const doc = {
    ...(queued && { mail: { confirmation: pendingAlertMail() } }),
    _id: new ObjectId(),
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
  const de = body.language === 'de';
  const checkInbox = de ? 'Fast geschafft. Bestätige den Suchauftrag über den Link in deiner E-Mail.'
    : 'Almost done. Confirm your alert with the link in your inbox.';
  try {
    if (alerts) {
      const result = await alerts.create(doc);
      if (result === 'inactive') return alertsRequirePro();
      if (result === 'full') return error(409, `You have ${MAX_SAVED_ALERTS} alerts. Delete one to add another.`);
    } else {
      if (await limited(db, req, 'free-alert', 10)) {
        return error(429, de ? 'Bitte versuche es später noch einmal.' : 'Please try again later.');
      }
      const created = await createFreeAlert(db, { ...doc, email, language: de ? 'de' : 'en' });
      if (!created) return NextResponse.json({ ok: true, message: checkInbox }, { status: 201, headers: privateHeaders });
    }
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
    subject: `Confirm your ${brand} co-op alert`,
    html: confirmationEmail(email, params, confirmUrl),
  })).ok;

  if (!alerts) {
    if (!queued && !sent) return error(503, de ? 'Die Bestätigung konnte nicht gesendet werden. Bitte versuche es später noch einmal.'
      : 'Could not send the confirmation. Please try again later.');
    return NextResponse.json({ ok: true, message: checkInbox }, { status: 201, headers: privateHeaders });
  }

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
  const alerts = await paidAlerts(db, req);
  if (!alerts) return alertsRequirePro();
  const cursor = req.nextUrl.searchParams.get('cursor');
  if (cursor !== null && !ObjectId.isValid(cursor)) return error(400, 'Invalid alert cursor.');
  const items = await alerts.list(cursor ? new ObjectId(cursor) : null, PAGE_SIZE + 1);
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
  const alerts = await paidAlerts(db, req);
  if (!alerts) return alertsRequirePro();
  const id = req.nextUrl.searchParams.get('id') ?? '';
  if (!ObjectId.isValid(id)) {
    return NextResponse.json({ error: 'Invalid id' }, { status: 400 });
  }
  const result = await alerts.remove(new ObjectId(id));
  if (result.deletedCount === 0) {
    return NextResponse.json({ error: 'Not found' }, { status: 404 });
  }
  const res = NextResponse.json({ ok: true });
  return res;
}
