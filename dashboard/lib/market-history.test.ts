import { expect, test } from '@jest/globals';
import { buildMarketReport, buyingSignals, fullMarketMonths } from './market-history';

const now = Date.parse('2026-03-19T12:00Z');
const home = { bezirk: '1020', price_total: 270000, area_m2: 60, processed_at: now - 1000,
  price_at_scrape: 300000, source_enum: 'willhaben', agency_name: 'Agency' };

test('Vienna calendar, prior asking prices, and a return with a second spell and a publisher sale', async () => {
  const data = await buildMarketReport([{ ...home, first_scraped_at: Date.parse('2025-12-31T23:30Z') / 1000,
    listing_status: 'taken', taken_at: new Date('2026-02-14T12:00Z'), offline_reason: 'sold',
    relist_events: [{ delisted_at: '2026-01-08T23:30:00', republished_at: Date.parse('2026-02-12T12:00Z'),
      price_at_removal: 290000, price_at_relist: 270000, agency_name: 'First agency' }] }], null, now);
  expect(data.months.slice(-4)).toMatchObject([
    { month: '2025-12', added: 0, days: null },
    { month: '2026-01', added: 1, offline: 1, days: 8, sold: 0, ask: 5000, reducedPct: 100 },
    { month: '2026-02', added: 0, offline: 1, days: 2, sold: 1, soldDays: 2, reducedPct: 0, relisted: 1 },
    { month: '2026-03', offline: 0, days: null, reducedPct: null },
  ]);
  expect(data.recent['2026-01'][0].returned).toBe(Date.parse('2026-02-12T12:00Z'));
  expect(data.agencies.find(a => a.label === 'First agency')?.months['2026-01'].offline).toBe(1);
  expect(data.districts.find(d => d.id === '1020')).toMatchObject({ days: 5, offline: 2, sold: 1 });
  expect(data.active).toBe(0);
});

test('scopes by district, keeps historical rows, excludes uncertain dates from medians and stale ads from live stock', async () => {
  const end = Date.parse('2026-02-28T15:00Z');
  const removed = { ...home, taken_at: end, listing_status: 'taken', url_is_valid: false };
  const data = await buildMarketReport([
    { ...home, availability_checked_at: now - 20000, availability_result: 'reachable' },
    { ...home, purchase_reserved: true }, { ...home, processed_at: end }, { ...home, url_is_valid: false },
    { ...removed, first_scraped_at: 'bad' }, { ...removed, first_scraped_at: end, first_seen_estimated: true },
    { ...removed, first_scraped_at: end + 5000 }, { ...removed, taken_at: 'bad' },
    { ...removed, first_scraped_at: end - 86400000, bezirk: '1100' },
    ...[1, 2, 25].map(d => ({ ...removed, first_scraped_at: end - d * 86400000 })),
  ], '1020', now);
  expect(data).toMatchObject({ active: 1, checked: 1, lower: 1, liveAsk: 4500 });
  expect(data.months.at(-2)).toMatchObject({ days: 2, timed: 3, offline: 5 });
  expect(data.districts.find(d => d.id === '1100')?.offline).toBe(1);
  expect(data.recent['2026-02']).toHaveLength(5);
});

test('even without observations the timing window covers the same twelve complete Vienna months', async () => {
  const { months } = await buildMarketReport([], null, now);
  const period = fullMarketMonths(months);
  expect(months).toHaveLength(25);
  expect(period).toHaveLength(12);
  expect(period[0].month).toBe('2025-03');
  expect(period.at(-1)?.month).toBe('2026-02');
  expect(fullMarketMonths(months.slice(-13))).toEqual(period);
});

test('timing signals require at least three eligible months and ignore thin observations and the open month', async () => {
  const report = await buildMarketReport([], null, now);
  const sample = fullMarketMonths(report.months).map((m, i) => ({ ...m, added: i, days: i, timed: i, priced: i, ask: 4000 + i }));
  expect(buyingSignals(sample.slice(0, 7)).ask).toBeNull();
  expect(buyingSignals(sample)).toMatchObject({ ask: { ask: 4005 }, days: { days: 11 },
    added: { added: 11 }, reducedPct: null });
});

test('price cuts use the closing price and require a known opening price', async () => {
  const ad = { ...home, listing_status: 'taken', first_scraped_at: '2026-02-01', taken_at: '2026-02-15' };
  const report = await buildMarketReport([
    { ...ad, price_at_removal: 300000 },
    { ...ad, price_at_scrape: undefined },
    { ...ad, price_at_removal: 290000 },
  ], null, now);
  expect(report.months.at(-2)).toMatchObject({ paired: 2, reduced: 1, reducedPct: 50, priced: 2 });
  expect(report.recent['2026-02'][0].last).toBe(300000);
});
