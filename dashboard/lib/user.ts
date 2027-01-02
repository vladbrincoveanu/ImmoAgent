import { randomBytes } from 'node:crypto';
import type { ClientSession, Db } from 'mongodb';
import type { NextRequest, NextResponse } from 'next/server';
import { hash, nonce } from './mcp/access';
import { localHost } from './operator';
import { site } from './site';

type Cookies = Pick<NextRequest['cookies'], 'get'>;
export const guestCookie = 'immo_user';
export const sessionCookie = process.env.VERCEL_ENV === 'production' ? '__Host-immo_session' : 'immo_session';
const lifetime = 30 * 86400;

export type Account = {
  _id: string;
  name: string;
  email: string;
  created_at: Date;
  last_sign_in: Date;
  sessions: { digest: string; expires: Date }[];
  admin?: boolean;
  history_since?: Date;
  // Set when the user agreed to marks. Earlier consent covers 20 opened listings and no shares.
  history_limit?: number;
  recent?: { id: string; viewed_at: Date; shared_at?: Date }[];
  // The mail job in waitlist_mail.py compares each price with the ad and moves it on. It owns due and attempts.
  watching?: { id: string; price: number | null; since: Date; due?: Date; attempts?: number }[];
  // Homes saved with the heart. The mail job owns price, due and attempts here too. It mails only while favourite_emails is set.
  favourites?: { id: string; price: number | null; since: Date; muted?: boolean; due?: Date; attempts?: number }[];
  favourite_emails?: Date;
  // The steps and details a buyer recorded for a favourite.
  tracking?: ({ id: string } & import('./favourites').Track)[];
  search_revision?: number;
  // Set when the user asked for the weekly email. start records that consent. lib/weekly-homes.ts owns the rest.
  weekly?: { start: Date; day?: string; sent?: string[]; stop?: string[]; mail?: object };
  ranking?: import('./purchase-ranking').RankingPreferences;
};

export const accounts = (db: Db) => db.collection<Account>('web_accounts');

export async function stopWeeklyMail(db: Db, token: string) {
  return (await accounts(db).updateOne({ 'weekly.stop': hash(token) }, { $unset: { weekly: '' } })).matchedCount > 0;
}

export type AccountWriteOptions = { session: ClientSession; maxTimeMS: number };

// A write to the profile in the same transaction serializes dependent writes
// with sign-out and deletion. Recheck the session on every retry.
export async function lockProfile(db: Db, cookies: Cookies, id: string,
  options: { session: ClientSession; maxTimeMS?: number }) {
  const active = sessionFilter(cookies);
  if (!active) return false;
  const owner = await accounts(db).updateOne({ _id: id, ...active }, { $inc: { search_revision: 1 } }, options);
  return owner.matchedCount === 1;
}

// This driver ignores withTransaction's timeoutMS. Limit each command and
// check the same deadline across retries before allowing the driver to commit.
export function accountTransaction<T>(db: Db, work: (options: AccountWriteOptions) => Promise<T>) {
  const limit = 8000;
  const deadline = Date.now() + limit;
  return db.client.withSession(session => session.withTransaction(async () => {
    const remaining = deadline - Date.now();
    if (remaining <= 0) throw new Error('Account transaction timed out');
    const result = await work({ session, maxTimeMS: remaining });
    if (Date.now() >= deadline) throw new Error('Account transaction timed out');
    return result;
  }, { maxCommitTimeMS: limit }));
}

// Never let an untrusted browser bookmark ID address an account's searches.
export function guestId(cookies: Cookies) {
  const value = cookies.get(guestCookie)?.value;
  return value && /^u_[0-9a-f]{24}$/.test(value) ? value : null;
}

export const newGuestId = () => 'u_' + randomBytes(12).toString('hex');

export function cookieOptions(req: NextRequest, maxAge: number) {
  return { maxAge, httpOnly: true, sameSite: 'lax' as const, path: '/',
    secure: process.env.VERCEL_ENV === 'production' || req.nextUrl.protocol === 'https:' };
}

export function sessionFilter(cookies: Cookies) {
  const token = cookies.get(sessionCookie)?.value;
  if (!token || !/^[\w-]{43}$/.test(token)) return null;
  return { sessions: { $elemMatch: { digest: hash(token), expires: { $gt: new Date() } } } };
}

// Most pages only need the profile. The history can be 16 KB, so ask for it explicitly.
export async function currentAccount(db: Db, cookies: Cookies, { history = false } = {}) {
  const active = sessionFilter(cookies);
  return active && accounts(db).findOne(active, { projection: { sessions: 0,
    'weekly.mail': 0, 'weekly.sent': 0, 'weekly.stop': 0,
    ...(!history && { recent: 0, 'tracking.steps': 0, 'tracking.details': 0 }) } });
}

/** What the browser needs to draw the hearts. `mail` is the switch that the mail job reads as well. */
export function favouriteState(account: Account | null): import('./favourites').FavouriteState {
  const tracked = new Set(account?.tracking?.map(home => home.id));
  return {
    homes: account?.favourites?.map(({ id, since, muted }) => ({ id, since: since.getTime(),
      ...(muted && { muted }), ...(tracked.has(id) && { tracked: true }) })) ?? [],
    emails: Boolean(account?.favourite_emails), mail: process.env.FAVOURITE_MAIL === '1',
  };
}

// The marker binds a tab to the session it rendered. It is never a credential.
export function profileMarker(cookies: Cookies) {
  const token = cookies.get(sessionCookie)?.value;
  return token ? hash('form/' + token) : 'guest';
}

// Check the live session and the offline grant together on every admin request.
export async function adminMarker(db: Db, cookies: Cookies) {
  const account = await currentAccount(db, cookies);
  return account?.admin === true ? profileMarker(cookies) : null;
}

export async function signIn(db: Db, req: NextRequest, res: NextResponse,
  identity: { sub: string; email: string; name: string }, weekly = false) {
  const now = new Date();
  const token = nonce();
  const device = { digest: hash(token), expires: new Date(now.getTime() + lifetime * 1000) };
  // Email can change. Only the issuer's verified subject identifies the account.
  const _id = 'acct_' + hash('google/' + identity.sub);
  await accounts(db).createIndex({ 'sessions.digest': 1 });
  await accounts(db).updateOne({ _id }, {
    $setOnInsert: { name: identity.name, created_at: now },
    // An empty box says nothing about an earlier choice, so it never switches the email off.
    $set: { email: identity.email, last_sign_in: now, ...(weekly && { 'weekly.start': now }) },
    $push: { sessions: { $each: [device], $slice: -5 } },
  }, { upsert: true });
  res.cookies.set(sessionCookie, token, cookieOptions(req, lifetime));
}

// Pin OAuth and form redirects to the public site, except for local development.
export function accountOrigin(req: NextRequest) {
  const host = req.headers.get('host');
  if (host && localHost(host)) {
    return req.nextUrl.protocol + '//' + host;
  }
  return site;
}

export function accountRequest(req: NextRequest) {
  const origin = accountOrigin(req);
  return req.headers.get('host') === new URL(origin).host && req.headers.get('origin') === origin;
}
