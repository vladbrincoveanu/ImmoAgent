import { expect, test } from '@jest/globals';
import { priceCheck } from './price-check';

const home = { bezirk: '1020', area_m2: 60, price_total: 149999 };
const district = { _id: '1020', avg_m2: 5000, median_m2: 5000, n: 5 };

test('only flag a low unit price with at least five district prices and a shortfall over 50%', () => {
  const check = priceCheck({ zones: [district] });
  expect(check(home)).toMatchObject({ price_warning: 'low', price_vs_avg_pct: null, price_sample: { n: 5 } });
  expect(priceCheck({ zones: [{ ...district, n: 10 }] })(home).price_vs_avg_pct).toBe(-50);
  expect(priceCheck({ zones: [{ ...district, n: 10 }] })({ ...home, price_excluded: true })).toMatchObject({ price_warning: 'low', price_vs_avg_pct: null });
  expect(priceCheck({ zones: [{ ...district, n: 10 }] })({ ...home, needs_work: true })).toMatchObject({ price_warning: undefined, price_vs_avg_pct: null });
  expect(check({ ...home, price_total: 150000 }).price_warning).toBeUndefined();
  expect(check({ ...home, is_genossenschaft: true })).toEqual({ price_vs_avg_pct: null });
  expect(priceCheck({ zones: [{ ...district, n: 10 }] })({ ...home, guide_price: true }))
    .toEqual({ price_warning: undefined, price_vs_avg_pct: null, price_sample: { n: 10, median: 5000 } });
  expect(check({ ...home, price_total: null })).toEqual({ price_vs_avg_pct: null });
  expect(check({ ...home, area_m2: null }).price_warning).toBeUndefined();
  expect(check({ ...home, bezirk: '1030' }).price_warning).toBeUndefined();
  expect(priceCheck({ zones: [{ ...district, n: 4 }] })(home).price_warning).toBeUndefined();
});
