import { NextRequest } from 'next/server';
import { site } from '@/lib/site';
import { adminMarker } from '@/lib/user';
import { getDb } from '@/lib/mongodb';
import { limited, count } from '@/lib/mcp/demand';
import { recordOffer } from '@/lib/mcp/offer-reach';
import { POST } from './route';

jest.mock('@/lib/mongodb', () => ({ getDb: jest.fn(() => ({})) }));
jest.mock('@/lib/user', () => ({ ...jest.requireActual('@/lib/user'), adminMarker: jest.fn() }));
jest.mock('@/lib/mcp/demand', () => ({ ...jest.requireActual('@/lib/mcp/demand'), limited: jest.fn(), count: jest.fn() }));
jest.mock('@/lib/mcp/offer-reach', () => ({ ...jest.requireActual('@/lib/mcp/offer-reach'), recordOffer: jest.fn() }));

const original = process.env;
beforeEach(() => {
  process.env = { ...original, VERCEL: '1', VERCEL_ENV: 'production' };
});
afterEach(() => {
  process.env = original;
  jest.clearAllMocks();
});

const view = { action: 'subscribe', event: 'view', source: 'pilot' };
function send(data: object, headers: Record<string, string> = {}) {
  return POST(new NextRequest(site + '/api/beta/view', {
    method: 'POST', body: JSON.stringify(data), headers: {
      origin: site, host: new URL(site).host, 'user-agent': 'browser', 'x-vercel-forwarded-for': '192.0.2.1', ...headers,
    },
  }));
}

test('separates paid clicks, price views, alert referrals and legacy campaign counts', async () => {
  const click = { ...view, event: 'click' };
  for (const data of [click, view, { ...view, action: 'explore' }, { source: 'legacy' }]) {
    expect((await send(data)).status).toBe(204);
  }
  expect(recordOffer).toHaveBeenCalledWith(getDb(), '192.0.2.1', 'browser', click);
  expect(recordOffer).toHaveBeenCalledTimes(3);
  expect(count).toHaveBeenCalledTimes(2);
  expect(count).toHaveBeenCalledWith(getDb(), 'pilot', 'views');
  expect(count).toHaveBeenCalledWith(getDb(), 'legacy', 'views');
});

test('rejects unexpected fields and origins before counting', async () => {
  expect((await send(view, { origin: 'https://other.invalid' })).status).toBe(403);
  expect((await send({ ...view, email: 'test@example.org' })).status).toBe(400);
  expect((await send({ ...view, action: 'paid' })).status).toBe(400);
  expect((await send({ ...view, event: 'checkout' })).status).toBe(400);
  expect(getDb).not.toHaveBeenCalled();
});

test('filters admins, test links, previews, bots, traffic without an address and excessive events', async () => {
  jest.mocked(adminMarker).mockResolvedValueOnce('admin');
  await send(view);
  jest.mocked(limited).mockResolvedValueOnce(true);
  await send(view);
  await send({ ...view, source: 'analytics_check' });
  await send(view, { 'user-agent': 'HeadlessChrome' });
  await send(view, { 'x-vercel-forwarded-for': '' });
  process.env.VERCEL_ENV = 'preview';
  await send(view);
  expect(recordOffer).not.toHaveBeenCalled();
  expect(count).not.toHaveBeenCalled();
});
