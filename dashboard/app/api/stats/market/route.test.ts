import { afterEach, beforeEach, expect, it, jest } from '@jest/globals';
import { unstable_cache } from 'next/cache';
import { NextRequest } from 'next/server';
import type { Db, Document } from 'mongodb';
import { gzipSync } from 'node:zlib';
import { warmMarketReport } from '@/lib/market-report';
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
const aggregate = jest.fn<() => (typeof ad)[] | AsyncIterable<typeof ad>>(() => [ad]);
const find = jest.fn(() => ({ toArray: async () => [] }));
// No prepared report yet, unless a test publishes one.
const stored = new Map<string, Document>();
const findOne = jest.fn(async ({ _id }: { _id: string }, _options?: unknown): Promise<Document | null> => stored.get(_id) ?? null);
const db = { collection: () => ({ aggregate, find, findOne }) };
const request = (query = '') => GET(new NextRequest('http://localhost/api/stats/market' + query));

beforeEach(() => {
  jest.clearAllMocks();
  jest.spyOn(Date, 'now').mockReturnValue(now);
  mockAccess.mockResolvedValue(db);
  mockCache.clear();
  stored.clear();
});

afterEach(() => { jest.restoreAllMocks(); });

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
  expect(aggregate).toHaveBeenCalledTimes(1);
  expect(await warm.json()).toMatchObject({ tracked: 1, asOf: now });
  expect(mockAccess).toHaveBeenCalledTimes(1);
  mockAccess.mockResolvedValueOnce(new Response(null, { status: 402 }));
  expect((await request()).status).toBe(402);
  expect(unstable_cache).toHaveBeenCalledTimes(2);

  jest.mocked(Date.now).mockReturnValue(now + 4 * 3_600_000 + 1);
  expect((await request()).status).toBe(200);
  expect(aggregate).toHaveBeenCalledTimes(2);
});

it('waits for the scheduled refresh and reports a failure even if readers can still use the snapshot', async () => {
  await request();
  jest.mocked(Date.now).mockReturnValue(now + 2 * 3_600_000);
  aggregate.mockImplementationOnce(() => { throw new Error('offline'); });
  await expect(warmMarketReport(db as unknown as Db)).rejects.toThrow('offline');
  expect((await request()).status).toBe(200);
  expect(aggregate).toHaveBeenCalledTimes(2);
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
  expect(aggregate).toHaveBeenCalledTimes(1);
  expect(mockAfter).toHaveBeenCalledTimes(1);
  await mockAfter.mock.calls[0][0]();
  expect(aggregate).toHaveBeenCalledTimes(2);
});

it('releases a stalled cursor at the deadline without caching a partial report or blocking a retry', async () => {
  const controller = new AbortController();
  // The first limit belongs to the search for a prepared report.
  jest.spyOn(AbortSignal, 'timeout').mockReturnValueOnce(new AbortController().signal).mockReturnValueOnce(controller.signal);
  jest.spyOn(console, 'error').mockImplementation(() => {});
  let resume!: () => void;
  const wait = new Promise<void>(resolve => { resume = resolve; });
  aggregate.mockReturnValueOnce((async function* () {
    yield ad;
    controller.abort();
    await wait;
  })());
  try {
    const response = await Promise.race([request(), new Promise<null>(resolve => setImmediate(resolve, null))]);
    expect(response?.status).toBe(503);
    expect(find).toHaveBeenCalledWith({}, expect.objectContaining({ signal: controller.signal }));
    expect(aggregate).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ signal: controller.signal }));
    expect(mockCache.size).toBe(0);
    expect((await request()).status).toBe(200);
  } finally {
    resume();
  }
});

it('keeps normalized filters separate and reuses a selection on a return visit', async () => {
  expect(await (await request('?district=1&size=medium')).json()).toMatchObject({ tracked: 1 });
  expect(await (await request('?district=1020&size=medium')).json()).toMatchObject({ tracked: 0 });
  expect(await (await request('?district=1010&size=small')).json()).toMatchObject({ tracked: 0 });
  expect(await (await request('?size=medium&district=1010')).json()).toMatchObject({ tracked: 1 });
  expect(aggregate).toHaveBeenCalledTimes(3);
  expect(mockAccess).toHaveBeenCalledTimes(4);
});

it('keeps a large agency breakdown under the data cache limit without losing any agencies', async () => {
  const ads = Array.from({ length: 10000 }, (_, i) => ({ ...ad, agency_name: 'Agency ' + i }));
  aggregate.mockReturnValueOnce(ads);
  const first = await (await request()).text();
  expect(first.length).toBeGreaterThan(2 * 1024 * 1024);
  expect(JSON.stringify([...mockCache.values()]).length).toBeLessThan(2 * 1024 * 1024);
  expect((await (await request()).json()).agencies).toHaveLength(ads.length);
  expect(aggregate).toHaveBeenCalledTimes(1);
});

function prepare(created: number, generation = 'one') {
  stored.set('market-v1', { created: new Date(created), generation });
  for (const [id, tracked] of [['city/all', 7], ['1010/medium', 3]] as const) {
    stored.set(`${generation}/${id}`, { payload: gzipSync(JSON.stringify({ asOf: created, tracked })) });
  }
}

it('serves the prepared report without reading any ads and rereads it only after the next run', async () => {
  prepare(now - 7 * 3_600_000);
  expect(await (await request()).json()).toEqual({ asOf: now - 7 * 3_600_000, tracked: 7 });
  expect(await (await request('?district=1&size=medium')).json()).toMatchObject({ tracked: 3 });
  findOne.mockClear();
  await request();
  expect(findOne.mock.calls.map(([query]) => query._id)).toEqual(['market-v1']);
  prepare(now, 'two');
  expect((await (await request()).json()).asOf).toBe(now);
  await warmMarketReport(db as unknown as Db);
  expect(aggregate).not.toHaveBeenCalled();
  expect(mockAfter).not.toHaveBeenCalled();
});

it('checks access before it reads a prepared report', async () => {
  prepare(now);
  mockAccess.mockResolvedValueOnce(new Response(null, { status: 402 }));
  expect((await request()).status).toBe(402);
  expect(findOne).not.toHaveBeenCalled();
});

it('keeps the prepared report and its date past Vienna midnight', async () => {
  const evening = Date.parse('2026-03-31T21:59Z');
  prepare(evening);
  jest.mocked(Date.now).mockReturnValue(evening + 120_000);
  expect((await (await request()).json()).asOf).toBe(evening);
  expect(aggregate).not.toHaveBeenCalled();
});

it('calculates live again once the prepared report is over a day old', async () => {
  prepare(now - 24 * 3_600_000);
  expect((await (await request()).json()).tracked).toBe(7);
  prepare(now - 24 * 3_600_000 - 1);
  expect(await (await request()).json()).toMatchObject({ asOf: now, tracked: 1 });
  expect(aggregate).toHaveBeenCalledTimes(1);
});

it('fails instead of reading the city history when a prepared report cannot be loaded', async () => {
  jest.spyOn(console, 'error').mockImplementation(() => {});
  prepare(now);
  stored.delete('one/city/all');
  expect((await request()).status).toBe(503);
  await expect(warmMarketReport(db as unknown as Db)).rejects.toThrow('Missing market report');
  expect(aggregate).not.toHaveBeenCalled();
});

it.each([['the latest set', 0, 3_000], ['the report', 1, 10_000]])('gives up on a silent connection while reading %s', async (_, read, limit) => {
  jest.spyOn(console, 'error').mockImplementation(() => {});
  prepare(now);
  const limits = [new AbortController(), new AbortController()];
  const timeout = jest.spyOn(AbortSignal, 'timeout');
  for (const { signal } of limits) timeout.mockReturnValueOnce(signal);
  if (read) findOne.mockImplementationOnce(async ({ _id }) => stored.get(_id)!);
  findOne.mockImplementationOnce(() => {
    limits[read].abort();
    return new Promise(() => {});
  });
  expect((await request()).status).toBe(503);
  expect(timeout).toHaveBeenLastCalledWith(limit);
  expect(findOne).toHaveBeenLastCalledWith(expect.anything(), { signal: limits[read].signal, maxTimeMS: limit });
  expect(aggregate).not.toHaveBeenCalled();
  expect((await request()).status).toBe(200);
});
