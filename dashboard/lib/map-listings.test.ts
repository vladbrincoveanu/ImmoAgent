import type { Db } from 'mongodb';

const mockCache = new Map<string, unknown>();
jest.mock('next/cache', () => ({ revalidateTag: jest.fn(), unstable_cache: (load: () => Promise<unknown>, key: string[]) => async () => {
  const id = key.join();
  if (!mockCache.has(id)) mockCache.set(id, await load());
  return mockCache.get(id);
} }));
const mockTop = jest.fn(async (_db, _params, _preferences, limit = 100) =>
  ({ page: { listings: Array.from({ length: limit }, (_, i) => ({ _id: String(i) })), nextOffset: null }, loadedAt: Date.now() }));
jest.mock('@/lib/top-listings', () => ({ topListings: mockTop }));

import { mapListings } from './map-listings';

const db = {} as Db;
beforeEach(() => { mockCache.clear(); mockTop.mockClear(); });

it('never gives Pro the shorter list that a free search with a walking limit loaded', async () => {
  const query = 'dest_lat=48.2&dest_lon=16.3&max_commute=15&unfinanceable=true&limit=200';
  expect((await mapListings(db, new URLSearchParams(query))).rows).toHaveLength(100);
  expect((await mapListings(db, new URLSearchParams(query), { limit: 200 })).rows).toHaveLength(200);
});

it('ranks by personal preferences without reading or filling the shared copy', async () => {
  const personal = { preferences: { '1010': 5 } as never };
  await mapListings(db, new URLSearchParams('min_rooms=3'), personal);
  await mapListings(db, new URLSearchParams('min_rooms=3'), personal);
  expect(mockTop).toHaveBeenCalledTimes(2);
  expect(mockCache.size).toBe(0);
});
