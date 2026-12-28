import { NextRequest, NextResponse } from 'next/server';
import { getDb } from '@/lib/mongodb';
import { hash, nonce } from '@/lib/mcp/access';
import { POST, GET } from './route';

jest.mock('@/lib/mongodb', () => ({ getDb: jest.fn() }));

const original = process.env;
const session = nonce();
const marker = hash('form/' + session);
const origin = 'https://immo-wien.xyz', callback = origin + '/api/admin/social/instagram';
const headers = { host: 'immo-wien.xyz', origin, cookie: 'immo_session=' + session };
const context = { params: Promise.resolve({ channel: 'instagram' }) };
const account = jest.fn();
const save = jest.fn();
beforeEach(() => {
  process.env = { ...original, SOCIAL_TOKEN_KEY: 'aa'.repeat(32), INSTAGRAM_APP_ID: '123', INSTAGRAM_APP_SECRET: 'private-test' };
  account.mockResolvedValue({ admin: true });
  (getDb as jest.Mock).mockReturnValue({ collection: () => ({ findOne: account, replaceOne: save }) });
  jest.spyOn(global, 'fetch').mockRejectedValue(new Error('private-test'));
});
afterEach(() => {
  process.env = original;
  jest.restoreAllMocks();
  jest.clearAllMocks();
});

function start(profile = marker) {
  return POST(new NextRequest(callback, {
    method: 'POST', headers, body: new URLSearchParams({ profile, action: 'connect' }),
  }), context);
}

test('consent binds the profile, channel and callback and keeps tokens off redirects', async () => {
  expect((await start('stale')).status).toBe(403);
  const redirect = await start() as NextResponse;
  const url = new URL(redirect.headers.get('location')!);
  expect(url.origin).toBe('https://www.instagram.com');
  expect(url.searchParams.get('redirect_uri')).toBe(callback);
  expect(url.searchParams.get('scope')).toBe('instagram_business_basic,instagram_business_content_publish');
  expect(url.href).not.toContain('private-test');
  const cookie = redirect.cookies.get('immo_social_consent')!;
  expect(cookie).toMatchObject({ httpOnly: true, secure: true, sameSite: 'lax', maxAge: 600 });
  const state = url.searchParams.get('state')!;
  const finish = (value: string, token = session) => GET(new NextRequest(callback + '?code=single&state=' + value, {
    headers: { ...headers, cookie: 'immo_session=' + token + '; immo_social_consent=' + cookie.value },
  }), context);
  await finish('bogus');
  await finish(state, nonce());
  account.mockResolvedValueOnce({ admin: false });
  await finish(state);
  expect(global.fetch).not.toHaveBeenCalled();
  const response = await finish(state);
  expect(global.fetch).toHaveBeenCalledTimes(1);
  expect(response.headers.get('location')).toBe(origin + '/admin/social?connection=failed&channel=instagram');
  expect(save).not.toHaveBeenCalled();
});

test('preview deployments cannot start account authorization', async () => {
  process.env.VERCEL_ENV = 'preview';
  expect((await start()).headers.get('location')).toBe(origin + '/admin/social?connection=failed&channel=instagram');
});

test('successful consent saves an encrypted grant and returns a clean URL', async () => {
  const grant = await start() as NextResponse;
  const state = new URL(grant.headers.get('location')!).searchParams.get('state');
  const cookie = grant.cookies.get('immo_social_consent')!;
  const finish = () => GET(new NextRequest(callback + '?code=single&state=' + state, {
    headers: { ...headers, cookie: headers.cookie + '; immo_social_consent=' + cookie.value },
  }), context);
  (global.fetch as jest.Mock)
    .mockResolvedValueOnce(Response.json({ access_token: 'short' }))
    .mockResolvedValueOnce(Response.json({ access_token: 'private-token', expires_in: 5184000 }))
    .mockResolvedValueOnce(Response.json({ user_id: '123', username: 'operator' }));
  const res = await finish();
  expect(res.headers.get('location')).toBe(origin + '/admin/social?connection=connected&channel=instagram');
  expect(save).toHaveBeenCalledWith({ _id: 'instagram' }, expect.objectContaining({ name: 'operator', user: '123' }), { upsert: true });
  expect(save.mock.calls[0][1].credential).not.toContain('private-token');
  expect(res.headers.get('set-cookie')).not.toContain('private-token');
  jest.spyOn(Date, 'now').mockReturnValue(Date.now() + 601000);
  expect((await finish()).headers.get('location')).toBe(origin + '/admin/social?connection=failed&channel=instagram');
  expect(global.fetch).toHaveBeenCalledTimes(3);
});

test('TikTok uses the account-holder URL, binds consent to the same admin and seals both tokens', async () => {
  const callback = origin + '/api/admin/social/tiktok';
  const context = { params: Promise.resolve({ channel: 'tiktok' }) };
  process.env.TIKTOK_CLIENT_ID = 'app';
  process.env.TIKTOK_CLIENT_SECRET = 'test-secret';
  const start = () => POST(new NextRequest(callback, {
    method: 'POST', headers, body: new URLSearchParams({ profile: marker, action: 'connect' }),
  }), context);
  process.env.TIKTOK_AUTH_URL = 'https://tiktok.com.invalid/authorize';
  expect((await start()).headers.get('location')).toBe(origin + '/admin/social?connection=failed&channel=tiktok');
  process.env.TIKTOK_AUTH_URL = 'https://www.tiktok.com/authorize?client_key=app&scope=profile&state=unused';
  const consent = await start() as NextResponse;
  const url = new URL(consent.headers.get('location')!);
  expect(url.searchParams.get('redirect_uri')).toBe(callback);
  expect(url.searchParams.get('client_key')).toBe('app');
  expect(url.searchParams.get('scope')).toBe('profile');
  expect(url.href).not.toContain('test-secret');
  const cookie = consent.cookies.get('immo_social_consent')!;
  const finish = (state: string) => GET(new NextRequest(callback + '?code=single&state=' + state, {
    headers: { ...headers, cookie: headers.cookie + '; immo_social_consent=' + cookie.value },
  }), context);
  await finish('unused');
  expect(global.fetch).not.toHaveBeenCalled();
  (global.fetch as jest.Mock)
    .mockResolvedValueOnce(Response.json({ code: 0, data: { open_id: 'brand', access_token: 'private-test',
      refresh_token: 'private-grant', expires_in: 86400, refresh_token_expires_in: 31536000 } }))
    .mockResolvedValueOnce(Response.json({ code: 0, data: { username: 'operator' } }));
  const result = await finish(url.searchParams.get('state')!);
  expect(result.headers.get('location')).toBe(origin + '/admin/social?connection=connected&channel=tiktok');
  const [[exchange, options], [me, init]] = (global.fetch as jest.Mock).mock.calls;
  expect(exchange).toBe('https://business-api.tiktok.com/open_api/v1.3/tt_user/oauth2/token/');
  expect(JSON.parse(options.body)).toEqual({ grant_type: 'authorization_code', client_id: 'app',
    client_secret: 'test-secret', auth_code: 'single', redirect_uri: callback });
  expect(new URL(me).searchParams.get('business_id')).toBe('brand');
  expect(init.headers['Access-Token']).toBe('private-test');
  expect(save.mock.calls[0][1]).toMatchObject({ _id: 'tiktok', name: 'operator', user: 'brand' });
  expect(JSON.stringify(save.mock.calls[0][1])).not.toContain('private-');
});
