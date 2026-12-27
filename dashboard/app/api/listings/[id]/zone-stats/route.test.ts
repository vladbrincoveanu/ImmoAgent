import { expect, it, jest } from '@jest/globals';
import { ObjectId } from 'mongodb';
import type { NextRequest } from 'next/server';

const mockAggregate = jest.fn();
jest.mock('@/lib/mongodb', () => ({
  getDb: () => ({ collection: () => ({ aggregate: mockAggregate }) }), ObjectId: jest.requireActual<typeof import('mongodb')>('mongodb').ObjectId,
}));

import { GET } from './route';

it('reads a district once for its zone figures', async () => {
  mockAggregate.mockReturnValueOnce({ next: async () => ({ bezirk: '1020', price_total: 400000, area_m2: 80 }) })
    .mockReturnValue({ toArray: async () => [{ count: 2, avg_ubahn_min: 6.54 }] });
  const response = await GET({} as NextRequest, { params: Promise.resolve({ id: String(new ObjectId()) }) });
  expect(await response.json()).toMatchObject({ total_in_district: 2, avg_ubahn_minutes: 6.5 });
  expect(response.headers.get('cache-control')).toBeNull();
  expect(mockAggregate).toHaveBeenCalledTimes(2);
});
