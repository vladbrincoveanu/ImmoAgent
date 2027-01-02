import { afterEach, beforeEach, expect, it, jest } from '@jest/globals';
import { unstable_cache } from 'next/cache';
import { NextRequest } from 'next/server';
import type { Db, Document } from 'mongodb';
import { loadMarketReport, publishMarketReport, warmMarketReport } from '@/lib/market-report';
import { GET } from './route';

const mockAccess = jest.fn<() => Promise<unknown>>();
jest.mock('@/lib/market-access', () => ({ marketAccess: () => mockAccess() }));
const mockAfter = jest.fn<(task: () => Promise<void>) => void>();
jest.mock('next/server', () => ({
  ...jest.requireActual<typeof import('next/server')>('next/server'),
  after: (task: () => Promise<void>) => mockAfter(task),
}));

// Keep the first snapshot so the tests can exercise the reader's age limits.
type Snapshot = { page: unknown; loadedAt: number };
const mockCache = new Map<string, Snapshot>();
jest.mock('next/cache', () => ({
  unstable_cache: jest.fn((load: () => Promise<Snapshot>, parts: string[]) => async () => {
    const key = JSON.stringify(parts);
    if (!mockCache.has(key)) mockCache.set(key, await load());
    return mockCache.get(key);
  }),
  revalidateTag: jest.fn(),
}));

const now = Date.parse('2026-03-19T13:00Z');
const ad = { bezirk: '1010', area_m2: 60, price_total: 300000, first_scraped_at: now - 86400000 };
const cursor = (rows: (typeof ad)[]) => ({ toArray: async () => rows });
// One query per district. Each report reads the scan history once, so count reports by `find`.
const ownDistrict = (pipeline: Document[], _options: Document) => cursor(pipeline[0].$match.bezirk === ad.bezirk ? [ad] : []);
const aggregate = jest.fn(ownDistrict);
const find = jest.fn(() => ({ toArray: async () => [] }));
const findOne = jest.fn<() => Promise<unknown>>(async () => null);
const replaceOne = jest.fn(async (_query: unknown, _value: unknown) => ({}));
const db = { collection: () => ({ aggregate, find, findOne, replaceOne }) };
const request = (query = '') => GET(new NextRequest('http://localhost/api/stats/market' + query));

beforeEach(() => {
  jest.clearAllMocks();
  jest.spyOn(Date, 'now').mockReturnValue(now);
  mockAccess.mockResolvedValue(db);
  mockCache.clear();
  aggregate.mockImplementation(ownDistrict);
});

afterEach(() => { jest.restoreAllMocks(); });

it('serves the completed worker report through the paid route and warm-up without another city scan', async () => {
  const mongo = db as unknown as Db;
  expect(await publishMarketReport(mongo)).toBe(1);
  expect(aggregate).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ maxTimeMS: 210000 }));
  const saved = replaceOne.mock.calls[0][1];
  findOne.mockResolvedValueOnce(saved).mockResolvedValueOnce(saved);
  await warmMarketReport(mongo);
  expect(await (await request()).json()).toMatchObject({ tracked: 1, asOf: now });
  expect(find).toHaveBeenCalledTimes(1);
  expect(findOne).toHaveBeenCalledWith({ _id: 'city-v1', asOf: { $gte: now - 4 * 3600000, $lte: now } });
  expect(await (await request('?district=1020')).json()).toMatchObject({ tracked: 0 });
  expect(findOne).toHaveBeenCalledTimes(2);
  jest.mocked(Date.now).mockReturnValue(now + 86400000);
  findOne.mockResolvedValueOnce(saved);
  expect(await (await request()).json()).toMatchObject({ asOf: now + 86400000 });
  aggregate.mockReturnValue(cursor([]));
  await expect(publishMarketReport(mongo)).rejects.toThrow('Empty Market report');
  aggregate.mockImplementation(ownDistrict);
  aggregate.mockImplementationOnce(() => { throw new Error('interrupted'); });
  await expect(publishMarketReport(mongo)).rejects.toThrow('interrupted');
  expect(replaceOne).toHaveBeenCalledTimes(1);
});

it('rolls the daily figures over at Vienna midnight even with a recent report', async () => {
  jest.mocked(Date.now).mockReturnValue(Date.parse('2026-03-31T21:59Z'));
  expect((await (await request()).json()).current).toBe('2026-03');
  jest.mocked(Date.now).mockReturnValue(Date.parse('2026-03-31T22:00Z'));
  expect((await (await request()).json()).current).toBe('2026-04');
});

it('serves the warm city report between two-hour warm-ups without waiting for another scan', async () => {
  await warmMarketReport(db as unknown as Db);
  jest.mocked(Date.now).mockReturnValue(now + 90 * 60_000);
  const warm = await request('?size=all');
  expect(find).toHaveBeenCalledTimes(1);
  expect(await warm.json()).toMatchObject({ tracked: 1, asOf: now });
  expect(mockAccess).toHaveBeenCalledTimes(1);
  mockAccess.mockResolvedValueOnce(new Response(null, { status: 402 }));
  expect((await request()).status).toBe(402);
  expect(unstable_cache).toHaveBeenCalledTimes(2);

  jest.mocked(Date.now).mockReturnValue(now + 4 * 3_600_000 + 1);
  expect((await request()).status).toBe(200);
  expect(find).toHaveBeenCalledTimes(2);
});

it('waits for the scheduled refresh and reports a failure even if readers can still use the snapshot', async () => {
  await request();
  jest.mocked(Date.now).mockReturnValue(now + 2 * 3_600_000);
  aggregate.mockImplementationOnce(() => { throw new Error('offline'); });
  await expect(warmMarketReport(db as unknown as Db)).rejects.toThrow('offline');
  expect((await request()).status).toBe(200);
  expect(find).toHaveBeenCalledTimes(2);
});

it('returns the cached report and schedules a refresh with after()', async () => {
  await request();
  expect(mockAfter).not.toHaveBeenCalled();
  jest.mocked(Date.now).mockReturnValue(now + 90 * 60_000);
  const response = await request();
  expect((await response.json()).asOf).toBe(now);
  // Next waits for an automatic revalidation before closing the response body.
  expect(unstable_cache).toHaveBeenLastCalledWith(expect.any(Function), expect.any(Array),
    expect.objectContaining({ revalidate: 4 * 3600 }));
  expect(find).toHaveBeenCalledTimes(1);
  expect(mockAfter).toHaveBeenCalledTimes(1);
  await mockAfter.mock.calls[0][0]();
  expect(find).toHaveBeenCalledTimes(2);
});

it('releases a stalled cursor at the deadline without caching a partial report or blocking a retry', async () => {
  const controller = new AbortController();
  jest.spyOn(AbortSignal, 'timeout').mockReturnValueOnce(controller.signal);
  jest.spyOn(console, 'error').mockImplementation(() => {});
  let resume!: () => void;
  const wait = new Promise<void>(resolve => { resume = resolve; });
  aggregate.mockReturnValueOnce({ toArray: async () => {
    controller.abort();
    await wait;
    return [ad];
  } });
  try {
    const response = await Promise.race([request(), new Promise<null>(resolve => setImmediate(resolve, null))]);
    expect(response?.status).toBe(503);
    expect(find).toHaveBeenCalledWith({}, expect.objectContaining({ signal: controller.signal }));
    expect(aggregate).toHaveBeenCalledTimes(23);
    for (const [, options] of aggregate.mock.calls) expect(options.signal).toBe(controller.signal);
    expect(mockCache.size).toBe(0);
    expect((await request()).status).toBe(200);
  } finally {
    resume();
  }
});

it('reads at most eight districts at once and joins them in the same order whichever finishes first', async () => {
  const end = new Date(now - 3600000);
  const replies: (() => void)[] = [];
  aggregate.mockImplementation(pipeline => ({ toArray: () => new Promise(resolve => {
    const { bezirk } = pipeline[0].$match;
    // Twenty removals in a day would count as catch-up, so only three districts have one.
    replies.push(() => resolve(bezirk > '1030' ? [] : [{ ...ad, bezirk, listing_status: 'taken', taken_at: end } as typeof ad]));
  }) }));
  const read = async (order: (list: typeof replies) => typeof replies) => {
    const report = loadMarketReport(db as unknown as Db, null, 'all');
    for (const waiting of [8, 8, 7]) {
      await new Promise(resolve => setImmediate(resolve));
      expect(replies).toHaveLength(waiting);
      for (const reply of order(replies.splice(0))) { reply(); await Promise.resolve(); }
    }
    return report;
  };
  const report = await read(list => list);
  expect(report.recent['2026-03'].map(row => row.district)).toEqual(['1010', '1020', '1030']);
  expect(await read(list => list.reverse())).toEqual(report);
});

it('fails the whole report when one district fails', async () => {
  jest.spyOn(console, 'error').mockImplementation(() => {});
  aggregate.mockReturnValueOnce(cursor([ad]))
    .mockReturnValueOnce({ toArray: async () => { throw new Error('connection closed'); } });
  expect((await request()).status).toBe(503);
  expect(aggregate.mock.calls.length).toBeLessThan(23);
  expect(mockCache.size).toBe(0);
  expect((await request()).status).toBe(200);
});

it('keeps normalized filters separate and reuses a selection on a return visit', async () => {
  expect(await (await request('?district=1&size=medium')).json()).toMatchObject({ tracked: 1 });
  expect(await (await request('?district=1020&size=medium')).json()).toMatchObject({ tracked: 0 });
  expect(await (await request('?district=1010&size=small')).json()).toMatchObject({ tracked: 0 });
  expect(await (await request('?size=medium&district=1010')).json()).toMatchObject({ tracked: 1 });
  expect(find).toHaveBeenCalledTimes(3);
  expect(mockAccess).toHaveBeenCalledTimes(4);
});

it('keeps a large agency breakdown under the data cache limit without losing any agencies', async () => {
  const ads = Array.from({ length: 10000 }, (_, i) => ({ ...ad, agency_name: 'Agency ' + i }));
  aggregate.mockReturnValueOnce(cursor(ads));
  const first = await (await request()).text();
  expect(first.length).toBeGreaterThan(2 * 1024 * 1024);
  expect(JSON.stringify([...mockCache.values()]).length).toBeLessThan(2 * 1024 * 1024);
  expect((await (await request()).json()).agencies).toHaveLength(ads.length);
  expect(find).toHaveBeenCalledTimes(1);
});
