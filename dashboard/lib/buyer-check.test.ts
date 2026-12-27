import { expect, test } from '@jest/globals';
import { compareCharges, comparisonInput, screenInput, screenPurchase } from './buyer-check';
import { tenureFacts } from './purchase-tenure';

const garage = { label: 'Garage', price_eur: 19000, treatment: 'required_extra' };
const advert = { source: 'https://fixture.invalid/' + 'a'.repeat(160), observed_on: '2026-12-19', evidence_location: 'Description',
  headline_eur: 299000, extras: [garage], stated_package_eur: 318000 };
const screen = (changes = {}) => screenPurchase(screenInput.parse({
  advert: { ...advert, ...changes }, property_cap_eur: 300000, financing: { ltv_pct: 80 },
}));

test('only required, additional purchases increase the budget and financing basis', () => {
  expect(screen()).toMatchObject({ package_eur: 318000, over_cap_by_eur: 18000, charge_eur: 0,
    possession_status: 'unconfirmed', evidence: advert, financing: { cash_needed_eur: 99784.36 } });
  for (const treatment of ['optional', 'included']) {
    expect(screen({ extras: [{ ...garage, treatment }], stated_package_eur: 299000, possession: 'fixed_term_tenancy' }))
      .toMatchObject({ possession_status: 'occupied', package_eur: 299000, budget_status: 'within_advertised_budget' });
  }
  for (const property_cap_eur of [0, -1, 1.5, '300000']) {
    expect(screenInput.safeParse({ property_cap_eur, advert }).success).toBe(false);
  }
});

test.each([
  { extras: [garage, { ...garage, label: ' GARAGE ' }], stated_package_eur: 337000 },
  { extras: [{ ...garage, price_eur: undefined }], stated_package_eur: null },
  { extras: [{ ...garage, treatment: 'unclear' }], stated_package_eur: null },
  { stated_package_eur: 325000 },
])('withholds budget and loan figures for conflicting evidence %j', changes => {
  expect(screen(changes)).toMatchObject({ package_eur: null, over_cap_by_eur: null, financing: null, budget_status: 'unresolved' });
});

test('compare only two distinct citations for the same gross cost, month and unit', () => {
  const first = { unit_reference: 'A', month: '2026-10', basis: 'full_unit_total_gross', amount_cents: 23000,
    source_and_page: 'Exposé p. 1' };
  const compare = (changes: object, same_inclusions = true) => compareCharges(comparisonInput.parse({
    first, second: { ...first, source_and_page: 'Statement p. 2', ...changes }, same_inclusions,
  }));
  expect(compare({})).toMatchObject({ result: 'same', second_minus_first_cents: 0, first });
  expect(compare({ amount_cents: 22950 })).toMatchObject({ result: 'different', second_minus_first_cents: -50 });
  expect(compare({}, false).second_minus_first_cents).toBeNull();
  for (const changes of [{ month: '2026-11' }, { unit_reference: 'B' }, { source_and_page: ' EXPOSÉ p. 1 ' },
    ...['building_reserve_balance', 'operating_costs_only', 'reserve_contribution', 'special_assessment', 'unknown'].map(basis => ({ basis }))]) {
    expect(compare(changes)).toMatchObject({ result: 'needs_clarification', second_minus_first_cents: null });
  }
});

test('vacant wording cannot override a tenancy and silence is not vacancy', () => {
  expect(tenureFacts({ title: 'Nicht unbefristet vermietet. Kein Baurecht.' })).toMatchObject({
    possession: 'unknown', leasehold_disclosed: null,
  });
  expect(tenureFacts({ title: 'Bezugsfrei', purchase_description: 'Unbefristet vermietet', special_features: ['Baurecht'] }))
    .toMatchObject({ possession: 'open_ended_tenancy', possession_source: 'purchase_description', leasehold_disclosed: true });
  expect(tenureFacts({ available_from: 'sofort beziehbar' }).possession).toBe('advertised_available');
});
