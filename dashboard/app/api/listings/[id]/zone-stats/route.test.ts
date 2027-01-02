import { expect, it, jest } from '@jest/globals';
import { ObjectId } from 'mongodb';
import type { NextRequest } from 'next/server';

const mockAggregate = jest.fn();
jest.mock('@/lib/mongodb', () => ({
  getDb: () => ({ collection: () => ({ aggregate: mockAggregate }) }), ObjectId: jest.requireActual<typeof import('mongodb')>('mongodb').ObjectId,
}));

import { GET } from './route';

it('reads a district once for its zone figures', async () => {
  const rows = [5.08, 8].map(ubahn_walk_minutes => ({
    _id: new ObjectId(), bezirk: '1020', price_total: 400000, area_m2: 80,
    ubahn_walk_source: 'listing', ubahn_walk_minutes,
  }));
  mockAggregate.mockReturnValueOnce({ toArray: async () => [rows[0]] })
    .mockReturnValue({ toArray: async () => rows });
  const response = await GET({} as NextRequest, { params: Promise.resolve({ id: String(new ObjectId()) }) });
  expect(await response.json()).toMatchObject({ total_in_district: 2, avg_ubahn_minutes: 6.5 });
  expect(response.headers.get('cache-control')).toBeNull();
  // The ad, then the district's current ads and the withdrawn ads that only date them.
  expect(mockAggregate).toHaveBeenCalledTimes(3);
});
