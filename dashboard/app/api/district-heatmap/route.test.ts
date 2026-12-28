import { expect, it, jest } from '@jest/globals';

const live = (id: string, n: number, median: number | null) => ({ id, live: { n, median } });
jest.mock('@/lib/mongodb', () => ({ getDb: () => ({}) }));
jest.mock('@/lib/ranked-purchases', () => ({
  districtMedians: async () => [live('1020', 10, 6500.4), live('1030', 9, 7000), live('1040', 0, null)],
}));

import { GET } from './route';

it('colours only districts with the ten homes a card needs for its comparison', async () => {
  expect(await (await GET()).json()).toEqual({ districts: { 1020: { median_per_m2: 6500, count: 10 } } });
});
