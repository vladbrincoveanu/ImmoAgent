import { expect, test } from '@jest/globals';
import { saleFilters, searchFilters } from './market';

test('purchase searches keep their original first page unless the caller chooses an order or offset', () => {
  expect(searchFilters.parse({})).toMatchObject({ sort: 'precision', offset: 0, limit: 10 });
  expect(searchFilters.parse({ offset: 10000, sort: 'price_desc', min_price_eur: 300000, max_price_eur: 300000 }))
    .toMatchObject({ offset: 10000, sort: 'price_desc' });
});

test.each([
  { offset: -1 }, { offset: 1.5 }, { limit: 26 }, { sort: { price_total: -1 } },
  { sort: 'unknown' }, { max_ubahn_distance_m: -1 }, { min_price_eur: -1 },
  { min_price_eur: 300001, max_price_eur: 300000 },
])('rejects invalid search parameters %j', input => {
  expect(searchFilters.safeParse(input).success).toBe(false);
});

test('district comparisons and price cuts accept price bounds but reject page settings', () => {
  expect(saleFilters.safeParse({ min_price_eur: 100000, max_price_eur: 95000 }).success).toBe(false);
  expect(saleFilters.safeParse({ min_price_eur: 100000, max_price_eur: 150000 }).success).toBe(true);
  expect(saleFilters.safeParse({ offset: 0 }).success).toBe(false);
});
