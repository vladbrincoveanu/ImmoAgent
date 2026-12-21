import { rankCuts, recentCut } from './price-cuts';

const now = Date.UTC(2026, 11, 21, 12), day = 86_400_000;
const at = (days: number) => new Date(now - days * day).toISOString();
const ad = { _id: 'a', bezirk: '1180', source_enum: 'willhaben', rooms: 2, area_m2: 52, price_total: 299000,
  first_scraped_at: at(60), processed_at: now / 1000, price_history: [{ price_total: 315000, recorded_at: at(1) }] };

test('dates and measures a recorded cut', () => {
  expect(recentCut(ad, now)).toEqual({ before: 315000, price: 299000, pct: expect.closeTo(5.08, 2), at: now - day });
});

test.each([
  ['old', { price_history: [{ price_total: 315000, recorded_at: at(15) }] }],
  ['undated', { price_history: [{ price_total: 315000 }] }],
  ['a rise', { price_total: 330000 }],
  ['cosmetic', { price_total: 314000 }],
  ['a likely correction', { price_total: 200000 }],
  ['only a switch to the price before VAT', { price_total: 499000, area_m2: 102, price_history: [{ price_total: 599400, recorded_at: at(1) }] }],
  ['raised first', { price_history: [{ price_total: 299000, recorded_at: at(30) }, { price_total: 315000, recorded_at: at(1) }] }],
  ['mostly undoing a rise', { price_history: [{ price_total: 300000, recorded_at: at(30) }, { price_total: 330000, recorded_at: at(1) }] }],
  ['from price on request', { price_history: [{ price_total: null, price_on_request: true, recorded_at: at(1) }] }],
])('leaves out a change that is %s', (_, change) => {
  expect(recentCut({ ...ad, ...change }, now)).toBeNull();
});

test('counts a home once and puts the largest cut first', () => {
  const rows = [
    ad, { ...ad, _id: 'other site', source_enum: 'immo_kurier', area_m2: 52.3 },
    { ...ad, _id: 'b', property_id: 'p', price_total: 250000, price_history: [{ price_total: 280000, recorded_at: at(2) }] },
    { ...ad, _id: 'matched ad', property_id: 'p', price_total: 255000, price_history: [{ price_total: 280000, recorded_at: at(2) }] },
    { ...ad, _id: 'unknown district', bezirk: '2340' },
  ];
  expect(rankCuts(rows, now).map(cut => cut.id)).toEqual(['b', 'a']);
});
