import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import type { Document } from 'mongodb';
import { revalidateTag, unstable_cache } from 'next/cache';
import type { NextRequest } from 'next/server';
import { coopBaseQuery } from '@/lib/coop-query';
import { invalidatePurchasePages } from '@/lib/first-purchase-page';
import { PHOTO_QUERY } from '@/lib/listing-photo';
import { usualDownPayment } from '@/lib/purchase-listing-query';
import { freeListings } from '@/lib/site';

const mockAggregate = jest.fn();
const mockCollection = {
  aggregate: mockAggregate,
};
const mockDb = {
  collection: jest.fn(() => mockCollection),
};
const mockGetDb = jest.fn();

// Exercise the real Next.js data cache in first-purchase-page.spec.ts.
jest.mock('next/cache', () => ({
  unstable_cache: jest.fn(load => load),
  revalidateTag: jest.fn(),
}));

jest.mock('@/lib/mongodb', () => ({
  getDb: mockGetDb,
}), { virtual: true });

// Pro sees every result. The free limit has its own tests below.
const mockMembership = jest.fn();
jest.mock('@/lib/mcp/alert-access', () => ({ membership: mockMembership }));

import { GET as getTop } from './route';

function request(url: string): NextRequest {
  return new Request(url) as unknown as NextRequest;
}

function listingFilter(): Record<string, unknown> {
  const pipeline = mockAggregate.mock.calls[0][0] as Array<{ $match?: Record<string, unknown> }>;
  const filter = pipeline.find(stage => stage.$match?.$and)?.$match;
  if (!filter) throw new Error('Missing listing conditions');
  return filter;
}

import { GET as getMap } from '../map/route';

function conditionsFor(url: string, handler: (request: NextRequest) => Promise<Response>) {
  return handler(request(url)).then(async (response) => {
    expect(response.status).toBe(200);
    await response.json();
    return listingFilter().$and as Array<Record<string, unknown>>;
  });
}

beforeEach(() => {
  jest.clearAllMocks();
  mockGetDb.mockReturnValue(mockDb);
  mockMembership.mockReturnValue({ reservation: 'pro', accountId: null });
  mockAggregate.mockReturnValue({ toArray: async () => [] });
});

describe('GET /api/listings/top', () => {
  it('returns a database-paged search even when an in-flight batch ignores cancellation', async () => {
    const listing = { _id: 'home', title: 'Flat', scores: { default: 64 }, price_total: 320000 };
    mockAggregate.mockReturnValueOnce({ toArray: () => new Promise(() => {}) })
      .mockReturnValueOnce({ toArray: async () => [{ rows: [listing], count: [{ n: 41 }] }] });

    jest.useFakeTimers();
    try {
      const response = getTop(request('http://localhost/api/listings/top?ranking=location&district=1020&max_price=400000&min_score=50&limit=1&offset=2'));
      await jest.advanceTimersByTimeAsync(5000);
      expect(await (await response).json()).toMatchObject({
        rankingUnavailable: true, listings: [{ _id: 'home', score: 64 }], inventoryTotal: 41, nextOffset: 3,
      });
    } finally {
      jest.useRealTimers();
    }
    const [market, fallback] = mockAggregate.mock.calls;
    expect(market[1]).toMatchObject({ batchSize: expect.any(Number), signal: { aborted: true } });
    expect(fallback[1]).toHaveProperty('signal.aborted', false);
    const rows = (fallback[0] as Document[]).at(-1)!.$facet.rows;
    expect(rows[0].$match.$and).toContainEqual({ price_total: { $lte: 400000 } });
    expect(rows[0].$match.$and).toContainEqual({ $expr: expect.anything() });
    expect(rows).toEqual(expect.arrayContaining([{ $skip: 2 }, { $limit: 1 }]));
  });

  it('waits for fresh listings after more than five minutes without a refresh', async () => {
    jest.mocked(unstable_cache).mockReturnValueOnce(async () => ({
      loadedAt: Date.now() - 301_000, page: { listings: [{ _id: 'stale' }], total: 1 },
    }));
    const response = await getTop(request('http://localhost/api/listings/top'));
    expect(await response.json()).toMatchObject({ listings: [], total: 0 });
    expect(mockAggregate).toHaveBeenCalledTimes(1);
  });

  it('shares simultaneous misses by page size and releases the query after a failure', async () => {
    const url = 'http://localhost/api/listings/top';
    const error = jest.spyOn(console, 'error').mockImplementation(() => {});
    try {
      mockAggregate.mockReturnValueOnce({ toArray: async () => { throw new Error('offline'); } });
      const responses = await Promise.all([url, url + '?sort=score_desc', url + '?limit=20'].map(
        path => getTop(request(path))));
      expect(responses.map(r => r.status)).toEqual([500, 500, 200]);
      expect(mockAggregate).toHaveBeenCalledTimes(2);
      expect((await getTop(request(url))).status).toBe(200);
      expect(mockAggregate).toHaveBeenCalledTimes(3);
    } finally {
      error.mockRestore();
    }
  });

  it('does not let a query started before Refresh put withdrawn rows back into the cache', async () => {
    const url = 'http://localhost/api/listings/top';
    let finish!: () => void;
    const wait = new Promise<void>(resolve => { finish = resolve; });
    mockAggregate.mockReturnValueOnce({ toArray: async () => {
      await wait;
      return [{ rows: [{ _id: 'withdrawn' }], count: [{ n: 1 }] }];
    } });
    const old = getTop(request(url));
    const refreshed = await getTop(request(url + '?refresh=1'));
    expect(await refreshed.json()).toMatchObject({ total: 0 });
    expect(unstable_cache).toHaveBeenCalledTimes(1);
    expect(revalidateTag).toHaveBeenCalled();
    finish();
    expect(await (await old).json()).toMatchObject({ total: 0 });
  });

  it('shares one live fallback when both attempts to cache a page are invalidated', async () => {
    const url = 'http://localhost/api/listings/top';
    const invalidated = { toArray: async () => {
      await Promise.resolve();
      invalidatePurchasePages();
      return [{ rows: [{ _id: 'withdrawn' }], count: [{ n: 1 }] }];
    } };
    mockAggregate.mockReturnValueOnce(invalidated).mockReturnValueOnce(invalidated);
    const responses = await Promise.all([getTop(request(url)), getTop(request(url))]);
    for (const response of responses) {
      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({ listings: [], total: 0 });
    }
    expect(mockAggregate).toHaveBeenCalledTimes(3);
  });

  it('shows the best candidates when the exact search is still running, and skips the wait next time', async () => {
    const rows = [{ _id: 'home', title: 'Flat', price_total: 290000 }, { _id: 'next', title: 'Flat', price_total: 295000 }];
    const quick = { toArray: async () => [{ rows, loaded: [{ n: 501 }] }] };
    mockAggregate.mockReturnValueOnce({ toArray: () => new Promise(() => {}) }).mockReturnValue(quick);
    const url = 'http://localhost/api/listings/top?district=1230&max_price=300000&limit=1&sort=price_asc';
    const expected = { listings: [{ _id: 'home' }], total: 1, inventoryTotal: null, nextOffset: 1 };
    jest.useFakeTimers();
    try {
      const response = getTop(request(url));
      await jest.advanceTimersByTimeAsync(2500);
      expect(await (await response).json()).toMatchObject(expected);
    } finally {
      jest.useRealTimers();
    }
    expect(await (await getTop(request(url))).json()).toMatchObject(expected);
    expect(mockAggregate).toHaveBeenCalledTimes(3);
    const pipeline = mockAggregate.mock.calls[2][0] as Document[];
    // Candidates must be limited before the ads are loaded and their text is parsed.
    const limit = pipeline.findIndex(stage => stage.$limit === 501);
    expect(limit).toBeGreaterThan(0);
    expect(limit).toBeLessThan(pipeline.findIndex(stage => stage.$lookup));
  });

  it('keeps a few strict matches when the exact search times out', async () => {
    const late = new DOMException('late', 'TimeoutError');
    mockAggregate.mockReturnValueOnce({ toArray: () => new Promise((_, reject) => setTimeout(reject, 10_000, late)) })
      .mockReturnValueOnce({ toArray: async () => [{ rows: [{ _id: 'only', title: 'Flat' }], loaded: [{ n: 600 }] }] });
    jest.useFakeTimers();
    try {
      const response = getTop(request('http://localhost/api/listings/top?district=1220&commission_free=true'));
      await jest.advanceTimersByTimeAsync(10_000);
      expect(await (await response).json()).toMatchObject({ listings: [{ _id: 'only' }], nextOffset: 1 });
    } finally {
      jest.useRealTimers();
    }
  });

  it('shares one database deadline between filtered listings and district averages', async () => {
    mockAggregate.mockReturnValueOnce({ toArray: async () => [
      { rows: [{ _id: 'home', bezirk: '1020' }], count: [{ n: 1 }] },
    ] });
    const response = await getTop(request('http://localhost/api/listings/top?sources=willhaben'));
    expect(response.status).toBe(200);
    expect(mockAggregate).toHaveBeenCalledTimes(2);
    const options = mockAggregate.mock.calls[0][1] as { signal: AbortSignal };
    expect(options).toMatchObject({ signal: expect.any(AbortSignal) });
    expect(mockAggregate.mock.calls[1][1]).toHaveProperty('signal', options.signal);
  });

  it.each([
    ['', 40],
    ['sort=score_desc', 40],
    ['offset=0&min_score=0&profile=default&limit=20', 20],
  ])('caches the default purchase page for "%s" with a limit of %i', async (query, limit) => {
    const response = await getTop(request('http://localhost/api/listings/top?' + query));
    expect(response.status).toBe(200);
    expect(unstable_cache).toHaveBeenCalledWith(expect.any(Function), expect.arrayContaining([limit + '-all']),
      expect.objectContaining({ revalidate: 60 }));
    expect(mockAggregate.mock.calls[0][1]).toMatchObject({ signal: expect.any(AbortSignal) });
    const pipeline = mockAggregate.mock.calls[0][0] as Array<{ $facet?: { rows: object[] } }>;
    expect(pipeline.at(-1)?.$facet?.rows).toContainEqual({ $limit: limit });
  });

  it.each([
    'offset=40', 'limit=100', 'district=1020', 'min_score=50', 'sort=price_asc', 'profile=budget_buyer',
    'genossenschaft=true', 'sources=willhaben', 'include_leasehold=true', 'status=taken', 'future_filter=1',
    'unfinanceable=true', 'sort=score_desc&sort=price_asc',
  ])('keeps %s out of the default cache even on Refresh', async query => {
    for (const suffix of ['', '&refresh=1']) {
      const response = await getTop(request('http://localhost/api/listings/top?' + query + suffix));
      expect(response.status).toBe(200);
    }
    expect(unstable_cache).not.toHaveBeenCalled();
    expect(revalidateTag).not.toHaveBeenCalled();
    expect(mockAggregate).toHaveBeenCalledTimes(2);
  });

  it('narrows the first scan by district and applies budget and rooms after deduplication', async () => {
    const response = await getTop(request('http://localhost/api/listings/top?district=02&max_price=500000&min_rooms=3'));
    expect(response.status).toBe(200);
    const pipeline = mockAggregate.mock.calls[0][0] as Array<{ $match?: Record<string, unknown> }>;
    expect(pipeline[0]).toEqual({ $match: { bezirk: '1020' } });
    expect(pipeline[1].$match?.area_m2).toEqual({ $gt: 0 });
    expect(pipeline[2].$match?.$or).toContainEqual({ price_total: null, price_on_request: true });
    const { $facet } = pipeline.at(-1) as unknown as { $facet: Record<string, { $match?: Record<string, unknown> }[]> };
    expect($facet.rows[0].$match?.$and).toContainEqual({ price_total: { $lte: 500000 } });
    expect($facet.rows[0].$match).not.toHaveProperty('bezirk');
    expect($facet.rows[0].$match?.$and).toContainEqual({ rooms: { $gte: 3 } });
    expect($facet.rows[0].$match?.$and).toContainEqual(PHOTO_QUERY);
    expect($facet.count[0]).toEqual($facet.rows[0]);
    expect($facet.zones[0].$match).toHaveProperty('bezirk');
    expect($facet.zones[1]).toHaveProperty('$group');
  });

  it('sorts only keys and IDs before loading a deep page of listings', async () => {
    await getTop(request('http://localhost/api/listings/top?offset=19900&sort=score_desc'));
    const pipeline = mockAggregate.mock.calls[0][0] as Array<{ $facet?: { rows: object[] } }>;
    const rows = pipeline.at(-1)?.$facet?.rows;
    expect(rows?.slice(1, 6)).toEqual([
      { $project: { score: 1, processed_at: 1 } }, // MongoDB includes _id by default.
      { $sort: { score: -1, processed_at: -1, _id: 1 } },
      { $skip: 19900 }, { $limit: 100 },
      { $lookup: expect.objectContaining({ localField: '_id', foreignField: '_id' }) },
    ]);
  });

  it.each([
    { counted: 10, returned: 2, inventoryTotal: 9, nextOffset: 5 },
    { counted: 5, returned: 1, inventoryTotal: 4, nextOffset: null },
    { counted: 4, returned: 0, inventoryTotal: 3, nextOffset: null },
    { counted: 2, returned: 0, inventoryTotal: 2, nextOffset: null },
  ])('accounts for IDs lost during page lookup with $counted matches', async ({
    counted, returned, inventoryTotal, nextOffset,
  }) => {
    const rows = Array.from({ length: returned }, (_, i) => ({ _id: String(i) }));
    mockAggregate.mockReturnValueOnce({ toArray: async () => [{ rows, count: [{ n: counted }] }] });
    const response = await getTop(request('http://localhost/api/listings/top?limit=3&offset=3'));
    expect(await response.json()).toMatchObject({ total: returned, inventoryTotal, nextOffset });
  });

  it('combines the district and price cap with the co-op eligibility checks', async () => {
    const conditions = await conditionsFor(
      'http://localhost/api/listings/top?genossenschaft=true&district=02&max_price=1200', getTop);
    const pipeline = mockAggregate.mock.calls[0][0] as unknown[];
    expect(pipeline[0]).toEqual({ $match: { bezirk: '1020' } });
    expect(pipeline[1]).toEqual({ $match: coopBaseQuery() });
    expect(conditions).toEqual(expect.arrayContaining([
      { price_total: { $gt: 0 } }, { price_total: { $lte: 1200 } },
    ]));
  });

  it('excludes co-op rows from the default purchase feed', async () => {
    const response = await getTop(request('http://localhost/api/listings/top'));

    expect(response.status).toBe(200);
    expect(listingFilter().$and).toContainEqual({ is_genossenschaft: { $ne: true } });
  });

  it('returns co-op rents without purchase price gates or a district sales average', async () => {
    const rental = { _id: 'flat', is_genossenschaft: true, bezirk: '1020', price_total: 920 };
    mockAggregate.mockReturnValueOnce({ toArray: async () => [{ rows: [rental], count: [{ n: 1 }] }] });
    const response = await getTop(request('http://localhost/api/listings/top?genossenschaft=true'));

    const conditions = listingFilter().$and as Array<Record<string, unknown>>;
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      listings: [{ ...rental, price_vs_avg_pct: null }],
      inventoryTotal: 1,
      nextOffset: null,
    });
    const pipeline = mockAggregate.mock.calls[0][0] as Array<{ $facet?: Record<string, unknown> }>;
    const facet = pipeline.at(-1)?.$facet;
    expect(facet).not.toHaveProperty('zones');
    expect(facet?.count).toEqual([{ $count: 'n' }]);
    expect(facet?.rows).not.toContainEqual({ $match: { $and: conditions } });
    expect(pipeline[0]).toEqual({ $match: coopBaseQuery() });
    expect(conditions.some((condition) => '$expr' in condition)).toBe(false);
  });

  it.each([
    ['top', getTop],
    ['map', getMap],
  ])('uses the rental co-op query without purchase sqm gates for %s', async (_name, handler) => {
    const conditions = await conditionsFor(
      'http://localhost/api/listings?genossenschaft=true', handler);

    expect(conditions).not.toContainEqual(PHOTO_QUERY);
    const pipeline = mockAggregate.mock.calls[0][0] as unknown[];
    expect(pipeline[0]).toEqual({ $match: expect.objectContaining({ is_genossenschaft: true }) });
    expect(conditions.some((condition) => '$expr' in condition)).toBe(false);
  });

  it.each([
    ['top', getTop],
    ['map', getMap],
  ])('keeps co-ops out of the purchase query for %s', async (_name, handler) => {
    const conditions = await conditionsFor(
      'http://localhost/api/listings', handler);

    expect(conditions).toEqual(expect.arrayContaining([
      expect.objectContaining({ is_genossenschaft: { $ne: true } }),
    ]));
    expect(conditions.some((condition) => '$expr' in condition)).toBe(true);
  });
});

describe('without Pro', () => {
  const homes = (n: number, more: object = {}) => Array.from({ length: n }, (_, i) =>
    ({ _id: 'home' + i, title: 'Flat', price_total: 300000, bezirk: '1010', ...more }));
  beforeEach(() => { mockMembership.mockReturnValue(null); });

  it('shows only the free results whatever page or size is requested', async () => {
    mockAggregate.mockReturnValue({ toArray: async () => [{ rows: homes(freeListings + 1), count: [{ n: 41 }] }] });
    const response = await getTop(request('http://localhost/api/listings/top?district=1010&limit=100&offset=20'));
    const body = await response.json();
    expect(body).toMatchObject({ total: freeListings, inventoryTotal: 41, nextOffset: null, locked: true });
    expect(body.listings).toHaveLength(freeListings);
    expect(response.headers.get('cache-control')).toContain('private');
    const rows = (mockAggregate.mock.calls[0][0] as Document[]).find(stage => stage.$facet)!.$facet.rows;
    expect(rows).toEqual(expect.arrayContaining([{ $skip: 0 }, { $limit: freeListings + 1 }]));
  });

  it('chooses homes within the walking limit before cutting the results', async () => {
    const near = { address: 'Schottengasse 1, 1010 Wien' };
    const far = homes(freeListings + 3, { address: 'Taborstraße 20, 1020 Wien', bezirk: '1020' });
    mockAggregate.mockReturnValue({ toArray: async () => [
      { rows: [...far, { ...homes(1, near)[0], _id: 'near' }], count: [{ n: 24 }] }] });
    const response = await getTop(request('http://localhost/api/listings/top?dest_lat=48.2138&dest_lon=16.3637&max_commute=5'));
    const body = await response.json();
    expect(body.listings[0]._id).toBe('near');
    expect(body).toMatchObject({ total: freeListings, locked: false, inventoryTotal: null });
  });

  it('applies the bank down payment rule only for Auto', async () => {
    for (const handler of [getTop, getMap]) {
      const pipeline = async (query: string) => {
        mockAggregate.mockClear();
        await handler(request('http://localhost/api/listings?district=1010&profile=growing_family' + query));
        return JSON.stringify(mockAggregate.mock.calls);
      };
      expect(await pipeline('&ltv=auto')).toContain(JSON.stringify(usualDownPayment));
      expect(await pipeline('')).not.toContain(JSON.stringify(usualDownPayment));
    }
  });

  it('limits purchase pins but keeps every co-op', async () => {
    mockAggregate.mockReturnValue({ toArray: async () => [{ rows: homes(freeListings + 4), count: [{ n: freeListings + 4 }] }] });
    const pins = async (query: string) => (await getMap(request('http://localhost/api/listings/map' + query))).json();
    expect(await pins('?district=1010&profile=growing_family')).toMatchObject({ total: freeListings, locked: true });
    mockAggregate.mockReturnValue({ toArray: async () => homes(freeListings + 4) });
    expect(await pins('?genossenschaft=true')).toMatchObject({ total: freeListings + 4, locked: false });
    expect(mockMembership).toHaveBeenCalledTimes(1);
  });
});
