import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import type { Db } from 'mongodb';
import { graph, reddit, request, SocialError, userAgent, type Access } from './providers';
import type { Channel, Connection } from './types';

type Account = { _id: Channel; user: string; name: string; credential: string; expires?: number };
const accounts = (db: Db) => db.collection<Account>('social_accounts');
const day = 86_400_000;
const reconnect = () => new SocialError('Reconnect the original account before publishing.');

export function enabled(channel: Channel) {
  if (process.env.VERCEL_ENV && process.env.VERCEL_ENV !== 'production') return false;
  return /^[\da-f]{64}$/i.test(process.env.SOCIAL_TOKEN_KEY ?? '') && Boolean(channel === 'instagram'
    ? process.env.INSTAGRAM_APP_ID && process.env.INSTAGRAM_APP_SECRET
    : process.env.REDDIT_CLIENT_ID && process.env.REDDIT_CLIENT_SECRET && process.env.REDDIT_USERNAME);
}

// The operator grants a shared publisher access beyond one browser session.
// Bind each credential to its destination and never return it to the browser.
function seal(channel: Channel, user: string, value: string) {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', Buffer.from(process.env.SOCIAL_TOKEN_KEY!, 'hex'), iv);
  cipher.setAAD(Buffer.from(channel + '/' + user));
  return Buffer.concat([iv, cipher.update(value), cipher.final(), cipher.getAuthTag()]).toString('base64url');
}

function open(account: Account) {
  const data = Buffer.from(account.credential, 'base64url');
  const cipher = createDecipheriv('aes-256-gcm', Buffer.from(process.env.SOCIAL_TOKEN_KEY!, 'hex'), data.subarray(0, 12));
  cipher.setAAD(Buffer.from(account._id + '/' + account.user));
  cipher.setAuthTag(data.subarray(-16));
  return Buffer.concat([cipher.update(data.subarray(12, -16)), cipher.final()]).toString();
}

export async function connection(db: Db, channel: Channel): Promise<Connection> {
  const active = enabled(channel);
  const account = active && await accounts(db).findOne({ _id: channel }, { projection: { credential: 0 } });
  if (!account || (account.expires && account.expires <= Date.now())) return { enabled: active };
  return { enabled: true, user: account.user, name: account.name };
}

export async function disconnect(db: Db, channel: Channel, user: string) {
  await accounts(db).deleteOne({ _id: channel, user });
}

export function authorization(channel: Channel, callback: string, state: string) {
  const params = new URLSearchParams({ redirect_uri: callback, response_type: 'code', state });
  if (channel === 'instagram') {
    params.set('client_id', process.env.INSTAGRAM_APP_ID!);
    params.set('scope', 'instagram_business_basic,instagram_business_content_publish');
    params.set('force_reauth', 'true');
    return 'https://www.instagram.com/oauth/authorize?' + params;
  }
  params.set('client_id', process.env.REDDIT_CLIENT_ID!);
  params.set('scope', 'identity submit read');
  params.set('duration', 'permanent');
  return 'https://www.reddit.com/api/v1/authorize?' + params;
}

async function redditToken(fields: Record<string, string>) {
  const client = process.env.REDDIT_CLIENT_ID + ':' + process.env.REDDIT_CLIENT_SECRET;
  const data = await request('https://www.reddit.com/api/v1/access_token', {
    Authorization: 'Basic ' + Buffer.from(client).toString('base64'), 'User-Agent': userAgent(),
  }, new URLSearchParams(fields));
  if (!data?.access_token) throw reconnect();
  return data;
}

async function instagramToken(fields: Record<string, string>) {
  const path = fields.grant_type === 'ig_exchange_token' ? 'access_token' : 'refresh_access_token';
  const data = await request('https://graph.instagram.com/' + path + '?' + new URLSearchParams(fields), {});
  if (!data?.access_token || !(data.expires_in > 0)) throw reconnect();
  return { token: String(data.access_token), expires: Date.now() + Number(data.expires_in) * 1000 };
}

export async function connect(db: Db, channel: Channel, callback: string, code: string) {
  if (!enabled(channel)) throw reconnect();
  const exchange = { grant_type: 'authorization_code', redirect_uri: callback, code };
  let account: Account;
  if (channel === 'reddit') {
    const tokens = await redditToken(exchange);
    if (!tokens.refresh_token || !tokens.scope?.split(' ').includes('submit')) throw reconnect();
    const me = await request(reddit + '/api/v1/me', {
      Authorization: 'Bearer ' + tokens.access_token, 'User-Agent': userAgent(),
    });
    if (!me?.id || me.name?.toLowerCase() !== process.env.REDDIT_USERNAME!.toLowerCase()) throw reconnect();
    account = { _id: channel, user: me.id, name: me.name, credential: seal(channel, me.id, tokens.refresh_token) };
  } else {
    const body = new FormData();
    const client_secret = process.env.INSTAGRAM_APP_SECRET!;
    for (const [k, v] of Object.entries({ ...exchange, client_id: process.env.INSTAGRAM_APP_ID!, client_secret })) body.set(k, v);
    const response = await request('https://api.instagram.com/oauth/access_token', {}, body);
    const grant = response?.data?.[0] ?? response;
    if (!grant?.access_token || (grant.permissions && !grant.permissions.includes('instagram_business_content_publish'))) throw reconnect();
    const { token, expires } = await instagramToken({ grant_type: 'ig_exchange_token', client_secret, access_token: grant.access_token });
    const me = await request(graph + '/me?fields=user_id,username', { Authorization: 'Bearer ' + token });
    if (typeof me?.user_id !== 'string' || !/^\d+$/.test(me.user_id) || !me.username) throw reconnect();
    account = { _id: channel, user: me.user_id, name: me.username, credential: seal(channel, me.user_id, token), expires };
  }
  await accounts(db).replaceOne({ _id: channel }, account, { upsert: true });
}

export async function access(db: Db, channel: Channel, user: string, mode: 'use' | 'renew' = 'use'): Promise<Access> {
  if (!enabled(channel)) throw reconnect();
  const account = await accounts(db).findOne({ _id: channel, user });
  if (!account || (account.expires && account.expires <= Date.now())) throw reconnect();
  let token: string;
  try { token = open(account); } catch { throw reconnect(); }
  if (channel === 'reddit') {
    if (account.name.toLowerCase() !== process.env.REDDIT_USERNAME!.toLowerCase()) throw reconnect();
    token = (await redditToken({ grant_type: 'refresh_token', refresh_token: token })).access_token;
  } else if (account.expires! < Date.now() + 10 * day) {
    const fresh = await instagramToken({ grant_type: 'ig_refresh_token', access_token: token }).catch(error => {
      if (mode === 'renew') throw error;
      return null;
    });
    const changed = fresh && await accounts(db).updateOne({ _id: channel, user, credential: account.credential },
      { $set: { credential: seal(channel, user, fresh.token), expires: fresh.expires } });
    if (fresh && changed?.matchedCount) token = fresh.token;
    else {
      // Renewal may fail or race another photo. Only use a still-connected, unexpired grant.
      const current = await accounts(db).findOne({ _id: channel, user, expires: { $gt: Date.now() } });
      if (!current) throw reconnect();
      try { token = open(current); } catch { throw reconnect(); }
    }
  }
  return { channel, user, token };
}

// A scheduled photo can be more than one token lifetime away.
export async function maintainInstagram(db: Db) {
  if (!enabled('instagram')) return;
  const account = await accounts(db).findOne({
    _id: 'instagram', expires: { $gt: Date.now(), $lt: Date.now() + 10 * day },
  }, { projection: { user: 1 } });
  if (account) await access(db, 'instagram', account.user, 'renew');
}
