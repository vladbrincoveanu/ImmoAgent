import { beforeEach, expect, it, jest } from '@jest/globals';
import type { NextRequest } from 'next/server';

const mockGetDb = jest.fn();
const mockTrend = jest.fn<(db: unknown, district: string) => Promise<unknown[]>>();
jest.mock('@/lib/mongodb', () => ({ getDb: mockGetDb }));
jest.mock('@/lib/ranked-purchases', () => ({ districtTrend: mockTrend }));

import { GET } from './route';

const trend = (bezirk = '1020') => GET({} as NextRequest, { params: Promise.resolve({ bezirk }) });
const month = { ym: '2026-03', median_per_m2: 5000, count: 32 };

beforeEach(() => {
  mockTrend.mockReset();
  mockGetDb.mockReturnValue({});
});

it('shares a district trend only when it has months', async () => {
  mockTrend.mockResolvedValueOnce([month]).mockResolvedValueOnce([]);
  const found = await trend();
  expect(await found.json()).toEqual({ bezirk: '1020', months: [month] });
  expect(found.headers.get('cache-control')).toBe('public, s-maxage=300, stale-while-revalidate=86400');
  const empty = await trend();
  expect(await empty.json()).toEqual({ bezirk: '1020', months: [] });
  expect(empty.headers.get('cache-control')).toBeNull();
  expect(await (await trend('9999')).json()).toEqual({ bezirk: '9999', months: [] });
  expect(mockTrend).toHaveBeenCalledTimes(2);
});

it('never shares a failed trend', async () => {
  mockGetDb.mockReturnValueOnce(null);
  const unavailable = await trend();
  expect(unavailable.status).toBe(503);
  expect(unavailable.headers.get('cache-control')).toBeNull();
  mockTrend.mockRejectedValueOnce(new Error('offline'));
  await expect(trend()).rejects.toThrow('offline');
});
