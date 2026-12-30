import { expect, test } from '@jest/globals';
import { buyerFinancing, defaultLtv, financing, financingParams, priceForCash } from './financing';
import { filtersFromParams, paramsFromFilters } from './filters';

test('100% LTV covers the purchase price and leaves only fees upfront', () => {
  expect(financing(400000, 100)).toMatchObject({
    loan_eur: 400000, down_payment_eur: 0, cash_needed_eur: 46645, estimated_fees_eur: 46645,
    monthly_payment_eur: 1979.49,
  });
  expect(financing(400000, 90, 8, 0)).toMatchObject({
    loan_eur: 360000, down_payment_eur: 40000, cash_needed_eur: 72000, monthly_payment_eur: 1000,
  });
  expect(financing(400000, 0).monthly_payment_eur).toBe(0);
});

test('cash budget includes the boundary price with separately rounded down payment and fees', () => {
  expect(priceForCash(0, 100, 0)).toBeUndefined();
  for (const ltv of [0, 80, 90, 97.5, 100]) {
    const cap = priceForCash(44000, ltv)!;
    expect(financing(cap, ltv).cash_needed_eur).toBeLessThanOrEqual(44000);
    expect(financing(cap + 0.01, ltv).cash_needed_eur).toBeGreaterThan(44000);
  }
});

test('saved LTV filters round-trip zero, custom rates and cash limits, and default to 90%', () => {
  const params = new URLSearchParams('ltv=100&fees_pct=0&rate=0&max_equity=0');
  expect(financingParams(paramsFromFilters(filtersFromParams(params)))).toEqual({ ltv: 100, fees: 0, rate: 0 });
  for (const bad of ['101', '-1', 'Infinity', '1e2', 'NaN']) {
    expect(financingParams(new URLSearchParams('ltv=' + bad)).ltv).toBe(defaultLtv);
  }
  const unset = filtersFromParams(new URLSearchParams());
  expect(unset.ltv).toBe('90');
  expect(paramsFromFilters(unset).toString()).toBe('');
  const auto = paramsFromFilters({ ...unset, ltv: '' });
  expect(auto.toString()).toBe('ltv=auto');
  expect(filtersFromParams(auto).ltv).toBe('');
  expect(financingParams(auto).ltv).toBeUndefined();
});

test('the buyer’s cash decides the loan, up to the highest loan share', () => {
  const plan = (query: string, price = 400000, down?: number) => buyerFinancing(price, financingParams(new URLSearchParams(query)), down);
  // €44,000 in fees leaves €100,000 for the price.
  expect(plan('max_equity=144000&fees_pct=11')).toMatchObject({ ltv_pct: 75, down_payment_eur: 100000, loan_eur: 300000, cash_needed_eur: 144000 });
  expect(plan('max_equity=144000&fees_pct=11').monthly_payment_eur).toBe(financing(400000, 75).monthly_payment_eur);
  expect(plan('')).toEqual(financing(400000, 90));
  expect(plan('max_equity=220000&fees_pct=11').ltv_pct).toBe(56);
  expect(plan('max_equity=20000')).toEqual(financing(400000, 90));
  expect(plan('ltv=60&max_equity=100000')).toEqual(financing(400000, 60));
  expect(plan('max_equity=9999999')).toMatchObject({ ltv_pct: 0, loan_eur: 0, cash_needed_eur: 440885, monthly_payment_eur: 0 });
  expect(plan('ltv=auto&max_equity=144000', 400000, 30)).toEqual(financing(400000, 70));
});

test('buyer fees and monthly totals use the commission and advertised cost basis', () => {
  const agent = financing(300000, 90, undefined, undefined, { area_m2: 80, betriebskosten: 230, ruecklage_eur_month: 100 });
  expect(agent.cash_needed_eur).toBe(64573);
  expect(agent.monthly_total_eur).toBeCloseTo(agent.monthly_payment_eur + 330);
  const direct = financing(300000, 90, undefined, undefined, { commission_free: true, monthly_charges_eur: 300, ruecklage_eur_month: 50 });
  expect(direct.cash_needed_eur).toBe(53773);
  expect(direct.monthly_total_eur).toBeCloseTo(direct.monthly_payment_eur + 300);
  expect(priceForCash(53773, 90, undefined, true)).toBeGreaterThanOrEqual(300000);
});

test('a stored cost estimate does not replace the running cost rate or count the reserve twice', () => {
  // The scraper's estimate of €5.15/m² already contains a reserve and heating.
  const costs = { area_m2: 100, betriebskosten: 515, betriebskosten_estimated: true };
  expect(financing(300000, 90, undefined, undefined, costs)).toMatchObject({ operating_eur: 250, reserve_eur: 120, estimated_running: true });
  expect(financing(300000, 90, undefined, undefined, { ...costs, betriebskosten_estimated: false }))
    .toMatchObject({ operating_eur: 515, reserve_eur: 120, estimated_running: false });
});

it('adds a building loan to the monthly total, with or without a complete bill', () => {
  const plan = (costs: object) => financing(79000, 90, undefined, undefined, { area_m2: 35, ...costs });
  for (const costs of [{}, { monthly_charges_eur: 264 }]) {
    const [without, loan] = [plan(costs), plan({ ...costs, building_loan_eur_month: 942 })];
    expect(loan.monthly_total_eur).toBeCloseTo(without.monthly_total_eur + 942, 2);
    expect(loan.building_loan_eur).toBe(942);
  }
  expect(plan({ building_loan_eur_month: null }).building_loan_eur).toBe(0);
});
