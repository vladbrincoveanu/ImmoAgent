import { lastChecked, moveInCosts } from './move-in-costs';

test('separates a stated zero from a missing amount', () => {
  expect(moveInCosts({ deposit_eur: 0, abloese_eur: 1000 })).toEqual({ deposit: 'None', abloese: '€1,000', extra: '+ €1,000 Ablöse' });
  expect(moveInCosts({ deposit_eur: 0, abloese_eur: 0 }).extra).toBeNull();
  for (const row of [{}, { deposit_eur: null, abloese_eur: '1000', deposit_months: NaN }, { deposit_eur: -1 }]) {
    expect(moveInCosts(row)).toEqual({ deposit: null, abloese: null, extra: null });
  }
});

test('labels a deposit given in monthly rents as approximate', () => {
  const row = { deposit_months: 3, price_total: 1012.4 };
  expect(moveInCosts(row)).toMatchObject({ deposit: 'About €3,037 (3 months’ rent)', extra: '+ 3 months’ rent deposit' });
  expect(moveInCosts({ deposit_months: 1 }).deposit).toBe('1 month’s rent');
  // Old transfers can hold a one-off fee in price_total.
  expect(moveInCosts({ ...row, coop_kind: 'private_transfer' }).deposit).toBe('3 months’ rent');
});

test('formats German amounts', () => {
  expect(moveInCosts({ deposit_eur: 4028.1, abloese_eur: 25000 }, 'de').extra?.replace(/\s/g, ' '))
    .toBe('+ € 4.028,10 Kaution · + € 25.000,00 Ablöse');
});

test('dates the check by the page that confirmed the flat', () => {
  const day = new Date('2026-12-21T23:30:00Z');
  expect(lastChecked({ provider_checked_at: day, provider_terms_checked_at: 1 })).toEqual({ date: '22 Dec 2026', source: 'provider’s page' });
  expect(lastChecked({ provider_terms_checked_at: day.getTime() / 1000 })).toEqual({ date: '22 Dec 2026', source: 'MyGEWO' });
  expect(lastChecked({ coop_kind: 'private_transfer', transfer_checked_at: day.toISOString(), provider_checked_at: 1 }))
    .toEqual({ date: '22 Dec 2026', source: 'Willhaben ad' });
  expect(lastChecked({ processed_at: 1 })).toBeNull();
});
