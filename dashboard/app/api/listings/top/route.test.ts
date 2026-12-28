import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import type { Document } from 'mongodb';
import { revalidateTag, unstable_cache } from 'next/cache';
import type { NextRequest } from 'next/server';
import { coopBaseQuery } from '@/lib/coop-query';
import { invalidatePurchasePages } from '@/lib/first-purchase-page';
import { PHOTO_QUERY } from '@/lib/listing-photo';
import { rankedPurchases } from '@/lib/ranked-purchases';
import { RankingPending } from '@/lib/ranking-pending';
import { freeListings } from '@/lib/site';

// The ranking and Mongo integration have separate fixture tests. Isolate
// route caching, account limits and co-op selection from ranking internals.
jest.mock('@/lib/ranked-purchases', () => ({ rankedPurchases: jest.fn() }));
const rank = jest.mocked(rankedPurchases);
const result = (rows: Document[] = []) => ({ rows, revision: 'v1', homes: rows });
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
  rank.mockReset().mockResolvedValue(result());
  mockGetDb.mockReturnValue(mockDb);
  mockMembership.mockReturnValue({ reservation: 'pro', accountId: null });
  mockAggregate.mockReturnValue({ toArray: async () => [] });
});

describe('GET /api/listings/top', () => {
  it('never replaces an unavailable ranking with a different score', async () => {
    const log = jest.spyOn(console, 'error').mockImplementation(() => {});
    try {
      rank.mockRejectedValueOnce(new DOMException('late', 'TimeoutError'));
      const response = await getTop(request('http://localhost/api/listings/top?district=1020'));
      expect(response.status).toBe(500);
      expect(mockAggregate).not.toHaveBeenCalled();
    } finally { log.mockRestore(); }
  });

  it('says at once that rankings are being prepared, on the list and the map', async () => {
    rank.mockRejectedValue(new RankingPending());
    for (const [handler, path] of [[getTop, 'top'], [getMap, 'map']] as const) {
      const response = await handler(request(`http://localhost/api/listings/${path}?district=1020`));
      expect(response.status).toBe(503);
      expect(response.headers.get('Cache-Control')).toContain('no-store');
      expect(await response.json()).toMatchObject({ code: 'ranking_pending' });
    }
    expect(rank).toHaveBeenCalledTimes(2);
  });

  it('waits for fresh listings after more than five minutes without a refresh', async () => {
    jest.mocked(unstable_cache).mockReturnValueOnce(async () => ({
      loadedAt: Date.now() - 301_000, page: { listings: [{ _id: 'stale' }], total: 1 },
    }));
    const response = await getTop(request('http://localhost/api/listings/top'));
    expect(await response.json()).toMatchObject({ listings: [], total: 0 });
    expect(rank).toHaveBeenCalledTimes(1);
  });

  it('shares simultaneous misses by page size and releases the query after a failure', async () => {
    const url = 'http://localhost/api/listings/top';
    const error = jest.spyOn(console, 'error').mockImplementation(() => {});
    try {
      rank.mockRejectedValueOnce(new Error('offline'));
      const responses = await Promise.all([url, url + '?sort=score_desc', url + '?limit=20'].map(
        path => getTop(request(path))));
      expect(responses.map(r => r.status)).toEqual([500, 500, 200]);
      expect(rank).toHaveBeenCalledTimes(2);
      expect((await getTop(request(url))).status).toBe(200);
      expect(rank).toHaveBeenCalledTimes(3);
    } finally {
      error.mockRestore();
    }
  });

  it('does not let a query started before Refresh put withdrawn rows back into the cache', async () => {
    const url = 'http://localhost/api/listings/top';
    let finish!: () => void;
    const wait = new Promise<void>(resolve => { finish = resolve; });
    rank.mockImplementationOnce(async () => {
      await wait;
      return result([{ _id: 'withdrawn' }]);
    });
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
    const invalidated = async () => {
      await Promise.resolve();
      invalidatePurchasePages();
      return result([{ _id: 'withdrawn' }]);
    };
    rank.mockImplementationOnce(invalidated).mockImplementationOnce(invalidated);
    const responses = await Promise.all([getTop(request(url)), getTop(request(url))]);
    for (const response of responses) {
      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({ listings: [], total: 0 });
    }
    expect(rank).toHaveBeenCalledTimes(3);
  });

  it.each([
    ['', 40],
    ['sort=score_desc', 40],
    ['offset=0&min_score=0&profile=default&limit=20', 20],
  ])('caches the default purchase page for "%s" with a limit of %i', async (query, limit) => {
    const response = await getTop(request('http://localhost/api/listings/top?' + query));
    expect(response.status).toBe(200);
    expect(unstable_cache).toHaveBeenCalledWith(expect.any(Function), expect.arrayContaining(['buyer-v3-' + limit + '-all']),
      expect.objectContaining({ revalidate: 60 }));
    expect(rank).toHaveBeenCalledTimes(1);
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
    expect(query.includes('genossenschaft') ? mockAggregate : rank).toHaveBeenCalledTimes(2);
  });

  it.each([0, 4, 5, 6, 10])('pages after grouping with %i buildings', async count => {
    rank.mockResolvedValue(result(Array.from({ length: count }, (_, i) => ({ _id: String(i) }))));
    const res = await getTop(request('http://localhost/api/listings/top?offset=2&limit=3&district=1020&max_price=400000'));
    const body = await res.json();
    expect(body.inventoryTotal).toBe(count);
    expect(body.nextOffset).toBe(count > 5 ? 5 : null);
    expect(body.listings.map((row: Document) => row._id)).toEqual(['2', '3', '4'].slice(0, Math.max(0, count - 2)));
    expect(rank.mock.calls[0][1].get('max_price')).toBe('400000');
  });

  it('combines the district and price cap with the co-op eligibility checks', async () => {
    const conditions = await conditionsFor(
      'http://localhost/api/listings/top?genossenschaft=true&district=02&max_price=1200', getTop);
    const pipeline = mockAggregate.mock.calls[0][0] as unknown[];
    expect(pipeline[0]).toEqual({ $match: coopBaseQuery() });
    expect(conditions).toContainEqual({ price_total: { $gt: 0 } });
    expect(listingFilter()).toMatchObject({ bezirk: '1020', price_total: { $lte: 1200 } });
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
  ])('uses the buyer market for %s', async (_name, handler) => {
    expect((await handler(request('http://localhost/api/listings'))).status).toBe(200);
    expect(rank).toHaveBeenCalledTimes(1);
  });
});

describe('without Pro', () => {
  const homes = (n: number, more: object = {}) => Array.from({ length: n }, (_, i) =>
    ({ _id: 'home' + i, title: 'Flat', price_total: 300000, bezirk: '1010', ...more }));
  beforeEach(() => { mockMembership.mockReturnValue(null); });

  it('shows only the free results whatever page or size is requested', async () => {
    rank.mockResolvedValue(result(homes(41)));
    const response = await getTop(request('http://localhost/api/listings/top?district=1010&limit=100&offset=20'));
    const body = await response.json();
    expect(body).toMatchObject({ total: freeListings, inventoryTotal: 41, nextOffset: null, locked: true });
    expect(body.listings).toHaveLength(freeListings);
    expect(response.headers.get('cache-control')).toContain('private');
    expect(rank.mock.calls[0][1].has('offset')).toBe(false);
    expect(body.listings[0]._id).toBe('home0');
  });

  it('passes the destination to the ranking before taking the first 20', async () => {
    rank.mockResolvedValue(result(homes(1, { address: 'Schottengasse 1, 1010 Wien' })));
    const response = await getTop(request('http://localhost/api/listings/top?dest_lat=48.2138&dest_lon=16.3637&max_commute=5'));
    expect(rank.mock.calls[0][1].get('max_commute')).toBe('5');
    expect(await response.json()).toMatchObject({ total: 1, locked: false, inventoryTotal: null });
  });

  it('applies the bank down payment rule only for Auto', async () => {
    for (const handler of [getTop, getMap]) {
      for (const query of ['&ltv=auto', '']) {
        await handler(request('http://localhost/api/listings?district=1010' + query));
        expect(rank.mock.calls.at(-1)![1].get('unfinanceable')).toEqual(query ? 'false' : null);
      }
    }
  });

  it('limits purchase pins but keeps every co-op', async () => {
    rank.mockResolvedValue(result(homes(freeListings + 4)));
    const pins = async (query: string) => (await getMap(request('http://localhost/api/listings/map' + query))).json();
    expect(await pins('?district=1010&profile=growing_family')).toMatchObject({ total: freeListings, locked: true });
    mockAggregate.mockReturnValue({ toArray: async () => homes(freeListings + 4) });
    expect(await pins('?genossenschaft=true')).toMatchObject({ total: freeListings + 4, locked: false });
    expect(mockMembership).toHaveBeenCalledTimes(1);
  });
});
