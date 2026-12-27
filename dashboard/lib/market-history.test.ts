import { expect, test } from '@jest/globals';
import { buildMarketReport, buyingSignals, fullMarketMonths, goneWithin } from './market-history';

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
  const sample = fullMarketMonths(report.months).map((m, i) => ({ ...m, added: 25 + i, days: i, timed: 25 + i, priced: 25 + i, ask: 4000 + i }));
  expect(buyingSignals(sample.slice(0, 7)).ask).toBeNull();
  expect(buyingSignals(sample)).toMatchObject({ ask: { ask: 4005 }, days: { days: 11 },
    added: { added: 36 }, reducedPct: null });
  // Counts and durations from a month of incomplete tracking are not comparable. Asking prices are.
  expect(buyingSignals(sample.map(m => ({ ...m, partial: true })))).toMatchObject({ ask: { ask: 4005 }, days: null, added: null });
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

const at = (date: string) => Date.parse(date + 'T12:00Z') / 1000;
const taken = (date: string) => ({ listing_status: 'taken', taken_at: new Date(date + 'T12:00Z') });
const daily = (from: string, to: string) => Array.from({ length: (Date.parse(to) - Date.parse(from)) / 86400000 + 1 },
  (_, i) => new Date(Date.parse(from) + i * 86400000));

test('a portal read for the first time is catch-up, not new supply, and its ads carry no time online', async () => {
  const swept = Array.from({ length: 30 }, () => ({ ...home, first_scraped_at: at('2026-03-10') }));
  const report = await buildMarketReport([
    ...swept.slice(1), { ...swept[0], ...taken('2026-03-15') },
    { ...home, first_scraped_at: at('2026-03-11') },
    { ...home, first_scraped_at: at('2026-03-10'), source_enum: 'derstandard' },
    { ...home, first_scraped_at: at('2026-03-05') },
    { ...home, first_scraped_at: at('2026-03-05'), ...taken('2026-03-12') },
  ], null, now);
  expect(report.months.at(-1)).toMatchObject({ added: 3, backlogIn: 31, offline: 2, backlogOut: 0, timed: 1, days: 7, partial: true });
  expect(report.days.find(d => d.day === '2026-03-10')).toMatchObject({ added: 1, backlogIn: 30, scanned: true });
  expect(report.widened).toBe('2026-03-10');
  expect(report.week).toEqual({ added: 0, offline: 2, backlog: 0 });
  // A floor-area selection sees five of the swept ads. They stay catch-up because the portal is judged as a whole.
  const small = await buildMarketReport(swept.map((ad, i) => ({ ...ad, area_m2: i < 5 ? 40 : 60 })), null, now, [], row => row.area_m2 < 50);
  expect(small.months.at(-1)).toMatchObject({ added: 0, backlogIn: 5, partial: true });
  expect(small.widened).toBe('2026-03-10');
  const earlier = await buildMarketReport(swept, null, Date.parse('2026-03-14T12:00Z'));
  expect(earlier.week).toBeNull();
});

test('a removal sweep covers its neighbouring days across months without widening coverage', async () => {
  const removed = Array.from({ length: 20 }, (_, i) =>
    ({ ...home, first_scraped_at: at('2026-02-' + (i % 10 + 10)), ...taken('2026-03-01') }));
  const report = await buildMarketReport([
    ...removed, { ...home, first_scraped_at: at('2026-02-28') },
    { ...home, first_scraped_at: at('2026-03-02') },
    { ...home, source_enum: 'another portal', first_scraped_at: at('2026-03-02') },
  ], null, now);
  expect(report.widened).toBeNull();
  expect(report.months.at(-2)).toMatchObject({ added: 20, backlogIn: 1 });
  expect(report.months.at(-1)).toMatchObject({ added: 1, offline: 0, backlogIn: 1, backlogOut: 20 });
});

test('the first scan after a pause records removals without dating them', async () => {
  const scans = [...daily('2026-02-18', '2026-02-21'), ...daily('2026-03-01', '2026-03-19')];
  const ad = { ...home, first_scraped_at: at('2026-02-10') };
  const report = await buildMarketReport([{ ...ad, ...taken('2026-03-01') }, { ...ad, ...taken('2026-03-05') }], null, now, scans);
  expect(report.gaps).toEqual([{ from: '2026-02-22', to: '2026-02-28', resumed: '2026-03-01' }]);
  expect(report.months.at(-1)).toMatchObject({ offline: 1, backlogOut: 1, timed: 1, days: 23, partial: true });
  expect(report.recent['2026-03']).toHaveLength(1);
  expect(report.months.at(-2)).toMatchObject({ added: 2, partial: true });
  expect(report.days.find(d => d.day === '2026-02-25')?.scanned).toBe(false);
  // The ad found gone on 1 March has no removal date. It counts as online until we last read it, here never.
  expect(report.staying.followed).toBe(1);
  const stopped = await buildMarketReport([], null, now, daily('2026-03-01', '2026-03-10'));
  expect(stopped.gaps).toEqual([{ from: '2026-03-11', to: '2026-03-19', resumed: null }]);
  expect(stopped.week).toBeNull();
});

test('ads still online count for as long as they were followed', () => {
  const spells = [
    ...Array.from({ length: 20 }, () => ({ days: 1, ended: false, followed: 30 })),
    ...Array.from({ length: 20 }, () => ({ days: 2, ended: true, followed: 30 })),
    ...Array.from({ length: 20 }, () => ({ days: 3, ended: true, followed: 30 })),
  ];
  expect(goneWithin(spells, [2, 7, 60])).toEqual([{ days: 2, pct: 50 }, { days: 7, pct: 100 }, { days: 60, pct: null }]);
});

test('active ads are summarised by quartile for the selection, every district and each group', async () => {
  const live = (price: number, extra = {}) => ({ ...home, bezirk: '1070', area_m2: 50, price_total: price, price_at_scrape: price, ...extra });
  const report = await buildMarketReport([
    ...[200000, 250000, 300000, 350000].map(price => live(price, { rooms: 2 })),
    live(400000, { rooms: 5.5, area_m2: 100, price_at_scrape: 500000, condition: 'Erstbezug nach Sanierung' }),
    live(900000, { bezirk: '1010', price_at_scrape: undefined }), live(100000, { ...taken('2026-03-01') }),
  ], '1070', now);
  expect(report.stock).toMatchObject({ n: 5, p25: 4000, median: 5000, p75: 6000, price: 300000, area: 50, known: 5, lower: 1, cut: 20 });
  expect(report.city).toMatchObject({ n: 6, median: 5500 });
  expect(report.districts.find(d => d.id === '1010')?.live).toMatchObject({ n: 1, median: 18000, known: 0 });
  expect(report.segments.rooms).toEqual([expect.objectContaining({ key: '2', n: 4, median: 5500 }), expect.objectContaining({ key: '5', n: 1 })]);
  expect(report.segments.budget.map(g => g.key)).toEqual(['300', '400', '500']);
  expect(report.segments.size.map(g => [g.key, g.n])).toEqual([['medium', 4], ['large', 1]]);
  expect(report.segments.condition).toEqual([expect.objectContaining({ key: 'new', n: 1, lower: 1 })]);
  expect(report).toMatchObject({ active: 5, liveAsk: 5000, lower: 1, knownOpening: 5 });
});

test('an ad without a first-scrape date starts when its record was created', async () => {
  const created = (date: string) => ({ _id: { getTimestamp: () => new Date(date + 'T12:00Z') } });
  const report = await buildMarketReport([
    { ...home, ...created('2026-02-01'), ...taken('2026-02-11') },
    { ...home, ...created('2026-02-09'), first_scraped_at: at('2026-02-05'), ...taken('2026-02-11') },
    { ...home, ...created('2026-02-01'), first_scraped_at: at('2026-02-10'), first_seen_estimated: true, ...taken('2026-02-11') },
  ], null, now);
  expect(report.months.at(-2)).toMatchObject({ added: 3, offline: 3, timed: 3, days: 10 });
});
