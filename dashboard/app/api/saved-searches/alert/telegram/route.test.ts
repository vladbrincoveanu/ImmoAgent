import { afterEach, expect, it, jest } from '@jest/globals';
import type { NextRequest } from 'next/server';
import { GET } from './route';

jest.mock('@/lib/mongodb', () => ({ getDb: () => ({}) }));
jest.mock('@/lib/mcp/alert-access', () => ({ alertReservation: async () => 'paid-reservation' }));

const originalFetch = global.fetch;
const env = process.env;
afterEach(() => {
  global.fetch = originalFetch;
  process.env = env;
});

it('links only to the public bot handle and handles invalid or unavailable responses', async () => {
  process.env = { ...env, TELEGRAM_MAIN_BOT_TOKEN: 'test-secret' };
  const request = {} as NextRequest;
  global.fetch = async () => Response.json({ ok: true, result: { username: 'test_coop_bot' } });
  const result = await GET(request);
  expect(result.headers.get('Location')).toBe('https://t.me/test_coop_bot');
  expect(result.headers.get('Cache-Control')).toContain('no-store');
  global.fetch = async () => Response.json({ ok: true, result: { username: '../other' } });
  expect((await GET(request)).status).toBe(503);
  global.fetch = async () => { throw new Error('test-secret'); };
  expect(await (await GET(request)).text()).not.toContain('test-secret');
});
