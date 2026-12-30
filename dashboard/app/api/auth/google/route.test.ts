import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { OAuth2Client } from 'google-auth-library';
import { NextRequest, NextResponse } from 'next/server';
import { getDb } from '@/lib/mongodb';
import { hash } from '@/lib/mcp/access';
import { GET, POST } from './route';

jest.mock('@/lib/mongodb', () => ({ getDb: jest.fn() }));

const origin = 'https://immo-wien.xyz';
const endpoint = origin + '/api/auth/google';
const headers = { host: new URL(origin).host, origin };
const env = process.env;
const users = { createIndex: jest.fn(), updateOne: jest.fn() };
const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const encoded = (data: object) => Buffer.from(JSON.stringify(data)).toString('base64url');

beforeEach(() => {
  process.env = { ...env, SITE_OPERATOR_NAME: 'Example', SITE_OPERATOR_ADDRESS: 'Test Street 1',
    GOOGLE_CLIENT_ID: 'web-client', GOOGLE_CLIENT_SECRET: 'test-secret' };
  (getDb as jest.Mock).mockReturnValue({ collection: () => users });
  jest.spyOn(OAuth2Client.prototype, 'getFederatedSignonCertsAsync').mockResolvedValue({
    format: 'PEM', certs: { local: publicKey.export({ type: 'spki', format: 'pem' }).toString() },
  } as Awaited<ReturnType<OAuth2Client['getFederatedSignonCertsAsync']>>);
});

afterEach(() => {
  process.env = env;
  jest.restoreAllMocks();
  jest.clearAllMocks();
});

async function start(query = '', base = origin, body?: FormData) {
  const redirect = base + '/api/auth/google';
  const host = new URL(base).host;
  const res = await POST(new NextRequest(redirect + query, { method: 'POST', headers: { host, origin:base }, body }));
  const google = new URL(res.headers.get('location')!);
  expect(google.origin).toBe('https://accounts.google.com');
  expect(google.searchParams.get('redirect_uri')).toBe(redirect);
  expect(google.searchParams.get('scope')).toBe('openid email profile');
  expect(google.searchParams.get('code_challenge_method')).toBe('S256');
  expect(google.href).not.toContain('test-secret');
  if (!(res instanceof NextResponse)) throw new Error('Expected an OAuth redirect');
  const cookie = res.cookies.get('immo_google')!;
  expect(cookie).toMatchObject({ httpOnly: true, secure: base.startsWith('https:'), maxAge: 600, sameSite: 'lax' });
  const url = new URL(redirect);
  url.searchParams.set('state', google.searchParams.get('state')!);
  url.searchParams.set('code', 'one-use-code');
  const callback = () => GET(new NextRequest(url, { headers: { host, cookie: 'immo_google=' + cookie.value } }));
  return { callback, url, google };
}

function exchange(google: URL, overrides: Record<string, unknown> = {}) {
  const iat = Math.floor(Date.now() / 1000);
  const claims = { sub: 'subject', iss: 'https://accounts.google.com', aud: 'web-client', iat, exp: iat + 3600,
    email_verified: true, email: 'alex@example.org', name: 'Alex', nonce: google.searchParams.get('nonce'), ...overrides };
  const body = encoded({ alg: 'RS256', kid: 'local' }) + '.' + encoded(claims);
  const id_token = body + '.' + sign('sha256', Buffer.from(body), privateKey).toString('base64url');
  return jest.spyOn(OAuth2Client.prototype, 'getToken').mockImplementation((async () => ({
    tokens: { id_token: overrides.badSignature ? id_token + 'xx' : id_token },
  })) as never);
}

test.each(['a'.repeat(43), 'https://example.org/bad', '../account'])('only a valid preview can survive sign-in (%s)', async ref => {
  process.env.SHORTLISTS = 'test';
  const {callback,google} = await start('?shortlist='+encodeURIComponent(ref));
  expect(google.href).not.toContain(ref);
  exchange(google);
  expect((await callback()).headers.get('location')).toBe(origin+(ref.length === 43 ? '/shortlist?preview='+ref : '/account'));
});

test('localhost sign-in keeps the preview out of Google and returns to it after verification', async () => {
  delete process.env.VERCEL;
  delete process.env.VERCEL_ENV;
  process.env.SHORTLISTS = 'test';
  process.env.SHORTLIST_LOCAL = 'google';
  const local = 'http://localhost:3110';
  const ref = 'P'.repeat(43);
  const {callback,google} = await start('?shortlist='+ref,local);
  expect(google.href).not.toContain(ref);
  const tokenRequest = exchange(google);
  const response = await callback();
  const options = tokenRequest.mock.calls[0][0] as {codeVerifier:string};
  expect(createHash('sha256').update(options.codeVerifier).digest('base64url')).toBe(google.searchParams.get('code_challenge'));
  expect(response.headers.get('location')).toBe(local+'/shortlist?preview='+ref);
  expect(response.cookies.get('immo_session')).toMatchObject({httpOnly:true,sameSite:'lax',secure:false});
  expect(response.cookies.get('immo_google')?.maxAge).toBe(0);
  expect(response.cookies.has('immo_shortlist_device')).toBe(false);
});

test('verified Google subject creates a revocable session and the database receives only a digest', async () => {
  const { callback, google } = await start();
  const tokenRequest = exchange(google);
  const res = await callback();
  const options = tokenRequest.mock.calls[0][0] as { codeVerifier: string };
  expect(createHash('sha256').update(options.codeVerifier).digest('base64url')).toBe(google.searchParams.get('code_challenge'));
  expect(res.headers.get('location')).toBe(origin + '/account');
  expect(res.cookies.get('immo_google')).toMatchObject({ value: '', secure: true, maxAge: 0 });
  const cookie = res.cookies.get('immo_session')!;
  expect(cookie).toMatchObject({ httpOnly: true, secure: true, sameSite: 'lax' });
  const [filter, update] = users.updateOne.mock.calls[0];
  expect(filter).toEqual({ _id: 'acct_' + hash('google/subject') });
  expect(update.$setOnInsert.name).toBe('Alex');
  expect(update.$set.email).toBe('alex@example.org');
  expect(update.$push.sessions.$each[0].digest).toBe(hash(cookie.value));
  expect(JSON.stringify(update)).not.toContain(cookie.value);
});

test('only a ticked box starts the weekly email, and an empty one keeps an earlier choice', async () => {
  const form = new FormData();
  form.set('weekly', 'on');
  for (const body of [undefined, new FormData(), form]) {
    const { callback, google } = await start('', origin, body);
    exchange(google);
    await callback();
  }
  const [none, empty, ticked] = users.updateOne.mock.calls.map(([, update]) => update);
  for (const update of [none, empty]) expect(JSON.stringify(update)).not.toContain('weekly');
  expect(ticked.$set['weekly.start']).toEqual(ticked.$set.last_sign_in);
});

test.each([{ badSignature: true }, { nonce: 'different' }, { aud: 'another-site' },
  { iss: 'https://example.org' }, { email_verified: false }, { sub: '' }, { exp: 1 }])(
  'rejects invalid Google identity %j', async overrides => {
    const { callback, google } = await start();
    exchange(google, overrides);
    const res = await callback();
    expect(res.headers.get('location')).toBe(origin + '/account?error=signin');
    expect(res.cookies.has('immo_session')).toBe(false);
    expect(users.updateOne).not.toHaveBeenCalled();
  });

test('foreign requests and incorrect state cannot start or finish a login', async () => {
  const denied = await POST(new NextRequest(endpoint, { method: 'POST', headers: { ...headers, origin: 'https://example.org' } }));
  expect(denied.status).toBe(403);
  const { callback, google, url } = await start();
  const tokenRequest = exchange(google);
  url.searchParams.set('state', 'wrong');
  expect((await callback()).cookies.has('immo_session')).toBe(false);
  expect(tokenRequest).not.toHaveBeenCalled();
});

test.each(['SITE_OPERATOR_ADDRESS', 'SITE_OPERATOR_NAME', 'GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET'])(
  'login stays off without %s', async key => {
    delete process.env[key];
    const res = await POST(new NextRequest(endpoint, { method: 'POST', headers }));
    expect(res.headers.get('location')).toBe(origin + '/account?error=unavailable');
    expect(res.headers.get('set-cookie')).not.toMatch(/immo_google=[^;]/);
  });

test('login stays local when the database is unavailable or the host is not registered', async () => {
  const alternate = 'preview.example.org';
  const unexpected = await POST(new NextRequest('https://' + alternate + '/api/auth/google', {
    method: 'POST', headers: { host: alternate, origin: 'https://' + alternate },
  }));
  expect(unexpected.status).toBe(403);
  (getDb as jest.Mock).mockReturnValue(null);
  const unavailable = await POST(new NextRequest(endpoint, { method: 'POST', headers }));
  expect(unavailable.headers.get('location')).toBe(origin + '/account?error=unavailable');
});

test('cancellation and expiry return to the profile without exchanging a code', async () => {
  const { callback, google, url } = await start();
  const exchangeToken = exchange(google);
  url.searchParams.set('error', 'access_denied');
  expect((await callback()).headers.get('location')).toBe(origin + '/account?error=cancelled');
  url.searchParams.delete('error');
  jest.spyOn(Date, 'now').mockReturnValue(Date.now() + 601000);
  expect((await callback()).headers.get('location')).toBe(origin + '/account?error=signin');
  expect(exchangeToken).not.toHaveBeenCalled();
});
