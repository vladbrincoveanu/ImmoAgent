import { expect, test } from '@jest/globals';
import { defaultLtv, financing, financingParams, priceForCash } from './financing';
import { filtersFromParams, paramsFromFilters } from './filters';

test('100% LTV covers the purchase price and leaves only fees upfront', () => {
  expect(financing(400000, 100)).toMatchObject({
    loan_eur: 400000, down_payment_eur: 0, cash_needed_eur: 44000, estimated_fees_eur: 44000,
    monthly_payment_eur: 1863.83,
  });
  expect(financing(400000, 90, 8, 0)).toMatchObject({
    loan_eur: 360000, down_payment_eur: 40000, cash_needed_eur: 72000, monthly_payment_eur: 1000,
  });
  expect(financing(400000, 0).monthly_payment_eur).toBe(0);
});

test('cash budget includes the boundary price with separately rounded down payment and fees', () => {
  expect(priceForCash(0, 100, 0)).toBeUndefined();
  for (const ltv of [0, 80, 90, 97.5, 100]) {
    const cap = priceForCash(44000, ltv, 11)!;
    expect(financing(cap, ltv).cash_needed_eur).toBeLessThanOrEqual(44000);
    expect(financing(cap + 0.01, ltv).cash_needed_eur).toBeGreaterThan(44000);
  }
});

test('saved LTV filters round-trip zero, custom rates and cash limits, and default to 95%', () => {
  const params = new URLSearchParams('ltv=100&fees_pct=0&rate=0&max_equity=0');
  expect(financingParams(paramsFromFilters(filtersFromParams(params)))).toEqual({ ltv: 100, fees: 0, rate: 0 });
  for (const bad of ['101', '-1', 'Infinity', '1e2', 'NaN']) {
    expect(financingParams(new URLSearchParams('ltv=' + bad)).ltv).toBe(defaultLtv);
  }
  const unset = filtersFromParams(new URLSearchParams());
  expect(unset.ltv).toBe('95');
  expect(paramsFromFilters(unset).toString()).toBe('');
  const auto = paramsFromFilters({ ...unset, ltv: '' });
  expect(auto.toString()).toBe('ltv=auto');
  expect(filtersFromParams(auto).ltv).toBe('');
  expect(financingParams(auto).ltv).toBeUndefined();
});
