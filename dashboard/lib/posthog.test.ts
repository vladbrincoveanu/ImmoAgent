import { after, NextRequest } from 'next/server';
import { allowsPosthog, capture, posthogEnabled, startAnalytics } from './posthog';
import { landingAudience } from './search-report';

jest.mock('next/server', () => ({ ...jest.requireActual('next/server'), after: jest.fn() }));
const original = process.env;
const token = 'phc_' + 'fixture'.repeat(5);
const now = new Date('2026-12-29T10:00:00Z');
const request = (headers: Record<string, string>) => new NextRequest('https://immo-wien.xyz/api/search-visit', { headers });
const allow = { cookie: 'immo_analytics=allow' };

beforeEach(() => {
  process.env = { ...original, VERCEL: '1', VERCEL_ENV: 'production', POSTHOG_PROJECT_TOKEN: token };
  jest.spyOn(global, 'fetch').mockResolvedValue(new Response('ok'));
});

afterEach(() => {
  process.env = original;
  jest.clearAllMocks();
  jest.restoreAllMocks();
});

test('requires a production EU project token and an affirmative choice on each request', () => {
  expect(allowsPosthog(request({}))).toBe(false);
  expect(allowsPosthog(request({ cookie: 'immo_analytics=decline' }))).toBe(false);
  expect(allowsPosthog(request(allow))).toBe(true);
  for (const header of ['dnt', 'sec-gpc']) expect(allowsPosthog(request({ ...allow, [header]: '1' }))).toBe(false);
  for (const key of ['', 'phx_' + 'private'.repeat(5), 'phc_abc', token + ' ']) {
    process.env.POSTHOG_PROJECT_TOKEN = key;
    expect(posthogEnabled()).toBe(false);
  }
  process.env.POSTHOG_PROJECT_TOKEN = token;
  delete process.env.VERCEL;
  expect(allowsPosthog(request(allow))).toBe(false);
  process.env.VERCEL = '1';
  process.env.VERCEL_ENV = 'preview';
  expect(allowsPosthog(request(allow))).toBe(false);
  capture(startAnalytics('/coop', 'campaign', 'ig_miete_01'), ['visit_started'], now);
  expect(after).not.toHaveBeenCalled();
});

async function flush() {
  const callback = jest.mocked(after).mock.calls[0][0];
  if (typeof callback !== 'function') throw Error('Expected deferred capture');
  await callback();
}

test('sends only public dimensions after the response, using one random ID per visit', async () => {
  const entry = startAnalytics('/de/preissenkungen', 'campaign', 'X_KAUF_01');
  expect(entry.id).not.toBe(startAnalytics('/de/preissenkungen', 'campaign', 'X_KAUF_01').id);
  capture(entry, ['visit_started', 'page_viewed'], now, '/dashboard/listings/0123456789abcdef01234567');
  expect(fetch).not.toHaveBeenCalled();
  await flush();
  expect(fetch).toHaveBeenCalledTimes(1);
  const [url, options] = jest.mocked(fetch).mock.calls[0];
  expect(url).toBe('https://eu.i.posthog.com/batch/');
  expect(options).toMatchObject({ method: 'POST', redirect: 'error', headers: { 'Content-Type': 'application/json' } });
  const properties = {
    $process_person_profile: false, $is_server: true, $geoip_disable: true, channel: 'campaign', placement: 'x_kauf_01',
    landing_page: '/de/preissenkungen', landing_language: 'DE', audience: 'Buyers',
  };
  expect(JSON.parse(String(options?.body))).toEqual({ api_key: token, batch: [
    { event: 'visit_started', timestamp: now.toISOString(), distinct_id: entry.id, properties },
    { event: 'page_viewed', timestamp: now.toISOString(), distinct_id: entry.id, properties: { ...properties, page: '/dashboard/listings/[id]' } },
  ] });
});

test('does not export arbitrary tags, partner codes or private URLs', () => {
  for (const tag of ['apollo_email_987654321abc', 'ig_miete_01_person', 'phone1234567', 'x_kauf_0123456']) {
    expect(startAnalytics('/coop', 'campaign', tag).placement).toBe('campaign');
  }
  for (const path of ['/admin', '/account', '/coop?rent=900', '/confirm/secret']) {
    capture(startAnalytics(path, 'referral', 'reddit'), ['provider_clicked'], now);
  }
  expect(after).not.toHaveBeenCalled();
  expect(startAnalytics('/coop/private', 'referral', 'tiktok').placement).toBe('tiktok');
  expect(landingAudience('/coop/private')).toBe('Transfers');
  expect(landingAudience('/de/genossenschaftswohnungen/1220-wien')).toBe('Co-ops');
  expect(landingAudience('/')).toBe('General');
});

test('an unavailable collector does not fail the request or log its data', async () => {
  const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
  jest.mocked(fetch).mockRejectedValue(new Error(token));
  capture(startAnalytics('/coop', 'referral', 'reddit'), ['provider_clicked'], now);
  await flush();
  expect(warn).toHaveBeenCalledWith('[PostHog] Capture unavailable');
});
