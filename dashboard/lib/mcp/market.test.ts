import { expect, test } from '@jest/globals';
import type { Db, Document } from 'mongodb';
import { loadMarketReport } from '../market-report';
import { marketInsights } from './market-insights';
import { coopSearchFilters, mcpMarket, rentFilters, saleFilters, searchFilters } from './market';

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

test('only co-op search accepts paging and always requires whole, bounded page sizes', () => {
  expect(coopSearchFilters.parse({})).toMatchObject({ source: 'builder', offset: 0, limit: 10 });
  expect(coopSearchFilters.parse({ offset: 25, limit: 25, max_contribution_eur: 0 })).toMatchObject({ offset: 25, limit: 25 });
  for (const invalid of [{ offset: -1 }, { offset: 0.1 }, { offset: '25' }, { limit: 0 }, { limit: 26 }]) {
    expect(coopSearchFilters.safeParse(invalid).success).toBe(false);
  }
  expect(rentFilters.safeParse({ offset: 25 }).success).toBe(false);
});

test('district insights read every district, like the dashboard, so catch-up days are judged on the same ads', async () => {
  const queries: Document[] = [];
  const aggregate = (pipeline: Document[], options: Document) => {
    queries.push({ district: pipeline[0].$match.bezirk, options });
    return { toArray: async () => [] };
  };
  const db = { collection: () => ({ aggregate, find: () => ({ toArray: async () => [] }) }) } as unknown as Db;
  await marketInsights(mcpMarket(db, false), { district: '1020', size: 'medium' });
  const insights = queries.splice(0);
  await loadMarketReport(db, '1020', 'medium');
  expect(insights[0].options).toMatchObject({ signal: expect.any(AbortSignal) });
  expect(new Set(insights.map(query => query.district)).size).toBe(23);
  expect(queries.map(query => query.district)).toEqual(insights.map(query => query.district));
});
