import { OAuth2Client } from 'google-auth-library';
import { NextRequest, NextResponse } from 'next/server';
import { getDb } from '@/lib/mongodb';
import { hash, nonce } from '@/lib/mcp/access';
import { listingPath } from '@/lib/search-entry';
import { GET as callback, POST } from '../../auth/google/route';
import { GET } from './route';

jest.mock('@/lib/mongodb', () => ({ getDb: jest.fn() }));

const original = process.env;
const origin = 'https://immo-wien.xyz';
const endpoint = origin + '/api/admin/search-console';
const redirect = origin + '/api/auth/google';
const scope = 'https://www.googleapis.com/auth/webmasters.readonly';
const session = nonce();
const marker = hash('form/' + session);
const headers = { host: new URL(origin).host, origin, cookie: 'immo_session=' + session };
const account = jest.fn();
const filters = 'period=3&lang=DE&page=%2Fde%2Fgenossenschaftswohnungen%2F1220-wien&source=all';
const query = 'Genossenschaftswohnung Wien 1220';
const metrics = { clicks: 4, impressions: 80, ctr: 0.05, position: 3.25 };
const result = () => Response.json({ rows: [{ keys: [query], ...metrics, extra: 'private' }] });

beforeEach(() => {
  jest.useFakeTimers({ now: new Date('2026-03-30T12:00:00Z') });
  process.env = { ...original, SITE_OPERATOR_NAME: 'Example', SITE_OPERATOR_ADDRESS: 'Test Street',
    GOOGLE_CLIENT_ID: 'web-client', GOOGLE_CLIENT_SECRET: nonce() };
  delete process.env.VERCEL;
  account.mockResolvedValue({ admin: true });
  (getDb as jest.Mock).mockReturnValue({ collection: () => ({ findOne: account }) });
  jest.spyOn(OAuth2Client.prototype, 'getToken').mockImplementation((async () => ({
    tokens: { access_token: 'fixture-token', scope, expiry_date: Date.now() + 3600_000 },
  })) as never);
  jest.spyOn(global, 'fetch').mockImplementation(async () => result());
});

afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
  process.env = original;
});

function start(profile = marker, action = 'connect') {
  return POST(new NextRequest(redirect + '?search-console', {
    method: 'POST', headers, body: new URLSearchParams({ profile, filters, action }),
  }));
}

async function consent() {
  const res = await start() as NextResponse;
  const google = new URL(res.headers.get('location')!);
  expect(google.origin).toBe('https://accounts.google.com');
  expect(google.searchParams.get('redirect_uri')).toBe(redirect);
  expect(google.searchParams.get('scope')).toBe(scope);
  expect(google.searchParams.get('access_type')).toBe('online');
  expect(google.searchParams.get('code_challenge_method')).toBe('S256');
  expect(google.href).not.toContain('1220-wien');
  expect(google.href).not.toContain(marker);
  const flow = res.cookies.get('immo_gsc_flow')!;
  expect(flow).toMatchObject({ httpOnly: true, secure: true, sameSite: 'lax', path: '/api/auth/google', maxAge: 600 });
  const url = new URL(redirect);
  url.searchParams.set('state', google.searchParams.get('state')!);
  url.searchParams.set('code', 'one-use-code');
  const finish = (token = session) => callback(new NextRequest(url, { headers: {
    host: headers.host, cookie: 'immo_session=' + token + '; immo_gsc_flow=' + encodeURIComponent(flow.value),
  } }));
  return { finish, url, google };
}

async function connect() {
  const generate = jest.spyOn(OAuth2Client.prototype, 'generateCodeVerifierAsync');
  const { finish, google } = await consent();
  const { codeChallenge, codeVerifier } = await generate.mock.results[0].value;
  expect(google.searchParams.get('code_challenge')).toBe(codeChallenge);
  const res = await finish();
  expect(OAuth2Client.prototype.getToken).toHaveBeenCalledWith({ code: 'one-use-code', codeVerifier });
  expect(res.headers.get('location')).toBe(origin + '/admin/demand?' + filters + '&console=connected#google-queries');
  expect(res.cookies.has('immo_session')).toBe(false);
  expect(res.cookies.get('immo_gsc_flow')?.maxAge).toBe(0);
  const cookie = res.cookies.get('immo_gsc')!;
  expect(cookie).toMatchObject({ secure: true, httpOnly: true, sameSite: 'strict', maxAge: 3600, path: '/api/admin/search-console' });
  expect(res.headers.get('set-cookie')).not.toContain('fixture-token');
  return cookie.value;
}

function read(cookie: string, params = filters, token = session, profile = hash('form/' + token)) {
  return GET(new NextRequest(endpoint + '?' + params, { headers: {
    ...headers, cookie: 'immo_session=' + token + '; immo_gsc=' + cookie, 'X-Immo-Profile': profile,
  } }));
}

function body(index = 0) {
  return JSON.parse((global.fetch as jest.Mock).mock.calls[index][1].body);
}

test('reads only the selected canonical page and strips unrelated fields', async () => {
  const res = await read(await connect());
  expect(res.headers.get('cache-control')).toBe('private, no-store');
  expect(res.headers.get('x-robots-tag')).toBe('noindex');
  expect(await res.json()).toEqual({ status: 'ready', startDate: '2026-03-02', endDate: '2026-03-29', rows: [{ query, ...metrics }] });
  expect(global.fetch).toHaveBeenCalledWith(
    'https://www.googleapis.com/webmasters/v3/sites/' + encodeURIComponent(origin + '/') + '/searchAnalytics/query',
    expect.objectContaining({ method: 'POST', redirect: 'error', cache: 'no-store',
      headers: { Authorization: 'Bearer fixture-token', 'Content-Type': 'application/json' } }));
  expect(body()).toEqual({
    type: 'web', dimensions: ['query'], dataState: 'all', rowLimit: 100, startDate: '2026-03-02', endDate: '2026-03-29',
    dimensionFilterGroups: [{ groupType: 'and', filters: [
      { dimension: 'page', operator: 'equals', expression: origin + '/de/genossenschaftswohnungen/1220-wien' },
    ] }],
  });
  const closed = await start(marker, 'disconnect') as NextResponse;
  expect(closed.headers.get('location')).toContain(filters + '&console=closed');
  expect(closed.cookies.get('immo_gsc')).toMatchObject({ maxAge: 0, path: '/api/admin/search-console' });
});

test('requires a current admin and matching, unexpired state before exchanging a code', async () => {
  expect((await start('wrong')).status).toBe(403);
  const { finish, url } = await consent();
  expect((await finish(nonce())).cookies.has('immo_gsc')).toBe(false);
  account.mockResolvedValue({ admin: false });
  expect((await start()).status).toBe(403);
  expect((await finish()).cookies.has('immo_gsc')).toBe(false);
  account.mockResolvedValue({ admin: true });
  url.searchParams.set('error', 'access_denied');
  expect((await finish()).headers.get('location')).toContain(filters + '&console=cancelled');
  url.searchParams.delete('error');
  jest.advanceTimersByTime(600_001);
  expect((await finish()).cookies.has('immo_gsc')).toBe(false);
  expect(OAuth2Client.prototype.getToken).not.toHaveBeenCalled();
});

test('cannot reuse access after tampering, sign-out, expiry or revocation', async () => {
  const token = await connect();
  expect((await read(token, filters, session, 'wrong')).status).toBe(403);
  expect(await (await read(token, filters, nonce())).json()).toEqual({ status: 'connect' });
  expect(await (await read(token + 'extra')).json()).toEqual({ status: 'connect' });
  account.mockResolvedValueOnce(null);
  expect((await read(token)).status).toBe(403);
  jest.advanceTimersByTime(3600_001);
  expect(await (await read(token)).json()).toEqual({ status: 'connect' });
  expect(global.fetch).not.toHaveBeenCalled();
});

test('rejects private or arbitrary pages, raw IDs, unmatched languages and unknown periods', async () => {
  const token = await connect();
  for (const invalid of ['page=/account', 'page=//example.org', 'page=/de%3Fbudget%3D250',
    'page=/dashboard/listings/0123456789abcdef01234567', 'page=/de&lang=EN', 'period=5', 'lang=ru']) {
    expect((await read(token, invalid)).status).toBe(400);
  }
  expect(global.fetch).not.toHaveBeenCalled();
});

test('falls back to the exact host on a domain property and separates German from English pages', async () => {
  const token = await connect();
  (global.fetch as jest.Mock).mockResolvedValueOnce(Response.json({}, { status: 403 }));
  expect((await read(token, 'period=4&lang=EN')).status).toBe(200);
  expect((global.fetch as jest.Mock).mock.calls[1][0]).toContain('/sites/sc-domain%3Aimmo-wien.xyz/');
  expect(body(1)).toMatchObject({ startDate: '2026-02-02', endDate: '2026-03-01' });
  const [host, de] = body(1).dimensionFilterGroups[0].filters;
  expect(new RegExp(host.expression).test('https://other.immo-wien.xyz/')).toBe(false);
  expect(new RegExp(host.expression).test(origin + '/')).toBe(true);
  expect(de.operator).toBe('excludingRegex');
  await read(token, 'lang=DE');
  expect(body(2).dimensionFilterGroups[0].filters).toEqual([{ ...de, operator: 'includingRegex' }]);
  const regex = new RegExp(de.expression);
  expect(['/de', '/de/guide', '/de?q=1', '/details', '/coop/vienna'].map(p => regex.test(origin + p)))
    .toEqual([true, true, true, false, false]);
  await read(token, 'page=' + listingPath);
  const allListings = new RegExp(body(3).dimensionFilterGroups[0].filters[0].expression);
  expect(allListings.test(origin + '/dashboard/listings/0123456789abcdef01234567')).toBe(true);
  expect(allListings.test(origin + listingPath)).toBe(false);
});

test('asks Google for searches of eight or more words within the selected page', async () => {
  await read(await connect(), filters + '&long=1');
  const [page, long] = body().dimensionFilterGroups[0].filters;
  expect(page.dimension).toBe('page');
  expect(long).toMatchObject({ dimension: 'query', operator: 'includingRegex' });
  const regex = new RegExp(long.expression);
  expect(regex.test('genossenschaftswohnung wien 1220 mit balkon ohne hohe eigenmittel')).toBe(true);
  expect(regex.test('genossenschaftswohnung wien 1220 mit balkon ohne eigenmittel')).toBe(false);
});

test('never requests future Pacific days and handles an empty result', async () => {
  jest.setSystemTime(new Date('2026-03-29T22:30:00Z'));
  const token = await connect();
  expect(await (await read(token, 'period=0')).json()).toEqual({ status: 'pending' });
  expect(global.fetch).not.toHaveBeenCalled();
  (global.fetch as jest.Mock).mockResolvedValueOnce(Response.json({ responseAggregationType: 'byProperty' }));
  expect(await (await read(token, 'period=1')).json()).toEqual({
    status: 'ready', startDate: '2026-03-24', endDate: '2026-03-29', rows: [],
  });
  expect(body()).not.toHaveProperty('dimensionFilterGroups');
});

test('reports Google access and service errors without exposing sensitive responses', async () => {
  const token = await connect();
  for (const [status, reason, expected] of [[401, '', 'expired'], [403, 'accessNotConfigured', 'disabled'],
    [403, 'insufficientPermissions', 'denied'], [429, '', 'limited']] as const) {
    (global.fetch as jest.Mock).mockImplementation(async () =>
      Response.json({ error: { errors: [{ reason }], message: 'private' } }, { status }));
    expect(await (await read(token)).json()).toEqual({ status: expected });
  }
  (global.fetch as jest.Mock).mockRejectedValueOnce(new Error('private')).mockResolvedValueOnce(Response.json({ rows: [{}] }));
  for (let i = 0; i < 2; i++) {
    const res = await read(token);
    expect(res.status).toBe(502);
    expect(await res.text()).not.toContain('private');
  }
});
