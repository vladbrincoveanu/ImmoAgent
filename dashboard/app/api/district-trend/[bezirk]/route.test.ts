import { beforeEach, expect, it, jest } from '@jest/globals';
import type { NextRequest } from 'next/server';

const mockGetDb = jest.fn();
jest.mock('@/lib/mongodb', () => ({ getDb: mockGetDb }));

import { GET } from './route';

const mockAggregate = jest.fn();
const trend = () => GET({} as NextRequest, { params: Promise.resolve({ bezirk: '1020' }) });
const month = { _id: { y: 2026, m: 3 }, avg_price: 400000, avg_price_per_m2: 5000, count: 2 };

beforeEach(() => {
  mockAggregate.mockReset();
  mockGetDb.mockReturnValue({ collection: () => ({ aggregate: mockAggregate }) });
});

it('shares a district trend only when it has months', async () => {
  mockAggregate.mockReturnValueOnce({ toArray: async () => [month] }).mockReturnValueOnce({ toArray: async () => [] });
  const found = await trend();
  expect(await found.json()).toMatchObject({ months: [{ ym: '2026-03', count: 2 }] });
  expect(found.headers.get('cache-control')).toBe('public, s-maxage=300, stale-while-revalidate=86400');
  const empty = await trend();
  expect(await empty.json()).toEqual({ bezirk: '1020', months: [] });
  expect(empty.headers.get('cache-control')).toBeNull();
});

it('never shares a failed trend', async () => {
  mockGetDb.mockReturnValueOnce(null);
  const unavailable = await trend();
  expect(unavailable.status).toBe(503);
  expect(unavailable.headers.get('cache-control')).toBeNull();
  mockAggregate.mockReturnValueOnce({ toArray: async () => { throw new Error('offline'); } });
  await expect(trend()).rejects.toThrow('offline');
});
