import { expect } from '@playwright/test';
import { ObjectId, type Document } from 'mongodb';
import { test as base } from './mcp-fixture';
import { DISTRICT_CENTROIDS } from '../lib/district-centroids';
const maxRanked = 2000;

const districts = Object.keys(DISTRICT_CENTROIDS);

const test = base.extend<{ market: {
  add: (ads: Document[]) => Promise<ObjectId[]>;
  call: (name: string, args?: object) => Promise<Document>;
} }>({
  market: async ({ mcp: { db, run, invoke } }, provide) => {
    const homes = db.collection('listings');
    const now = new Date();
    try {
      await provide({
        async add(ads) {
          const rows = ads.map(ad => {
            const _id = new ObjectId();
            return { _id, run, title: 'Private title ' + _id, url: 'https://fixture.invalid/' + _id,
              bezirk: '1010', price_total: 300000, area_m2: 60, rooms: 3, processed_at: now,
              image_url: '/vienna-small.webp', ...ad };
          });
          await homes.insertMany(rows);
          return rows.map(row => row._id);
        },
        async call(name, args = {}) {
          const result = await invoke(name, args);
          expect(result.isError, result.isError && result.content[0].text).toBeFalsy();
          return result.structuredContent;
        },
      });
    } finally {
      await homes.deleteMany({ run });
    }
  },
});

test('ID lookup and Vienna-wide totals work above 10,000 homes', async ({ market: { add, call } }) => {
  const size = 10001;
  const ids = await add(Array.from({ length: size }, (_, i) => ({
    bezirk: districts[i % districts.length], year_built: 2026, price_total: 300000 + i,
    ...(i === size - 1 && { price_history: [{ price_total: 350000 }] }),
    ...(i === 0 && { price_history: [{ price_total: 30000000 }] }),
  })));
  const listing_id = String(ids.at(-1));
  const link = 'https://immo-wien.xyz/dashboard/listings/' + listing_id;
  expect(await call('search_listings', { listing_id })).toMatchObject({ matched_listings: 1, listings: [{ listing: link }] });
  expect((await call('search_listings', { listing_id, districts: ['1010'] })).listings).toEqual([]);
  expect((await call('search_listings', { listing_id, max_price_eur: 305000 })).listings).toEqual([]);
  const filter = { min_year_built: 2026 };
  const city = await call('compare_districts', filter);
  expect(city.listings).toBe(size);
  expect(city.districts[0].reduced_since_last_price).toBe(0);
  expect(city.districts[0].asking_eur).toMatchObject({ n: 435, median: 304991 });
  expect(city.districts.map((d: Document) => d.postcode)).toEqual(districts);
  expect(await call('compare_districts', { ...filter, districts })).toEqual(city);
  expect(await call('price_cuts', filter)).toMatchObject({ matched_listings: size, listings_with_previous_price: 1,
    reduced_listings: 1, largest_reductions: [{ listing: link, previous_eur: 350000, asking_eur: 310000 }] });
  expect(await call('search_listings', { ...filter, limit: 25, offset: 10000 })).toMatchObject({
    matched_listings: size, listings: [{ listing: link }], next_offset: null,
  });
});

test('MCP filters DER STANDARD before deduplication, paging, comparisons and history', async ({ market: { add, call }, request }) => {
  const now = new Date();
  const same = { title: 'Matching ad', address: 'Example 1', first_scraped_at: now };
  const [allowed, newer, legacy, byHost] = await add([
    { ...same, source_enum: 'willhaben', processed_at: new Date(now.getTime() - 60000) },
    { ...same, source_enum: 'derstandard', price_history: [{ price_total: 360000 }] },
    { source: 'DER STANDARD', price_total: 310000 },
    { url: 'https://immobilien.derstandard.at/detail/123', price_total: 320000 },
    { source_enum: 'derstandard', listing_status: 'taken', taken_at: now },
  ]);
  const district = '1010';
  const filters = { districts: [district] };
  expect(await call('search_listings', { ...filters, limit: 1 })).toMatchObject({
    candidates: 1, matched_listings: 1, next_offset: null, listings: [{ listing_id: String(allowed) }],
  });
  for (const id of [newer, legacy, byHost]) {
    expect(await call('search_listings', { listing_id: String(id) })).toMatchObject({ matched_listings: 0, listings: [] });
  }
  expect((await call('compare_districts', filters)).listings).toBe(1);
  expect(await call('price_cuts', filters)).toMatchObject({ matched_listings: 1, reduced_listings: 0 });
  const basis = await call('benchmark_apartment', { district, area_m2: 60, asking_price_eur: 300000 });
  expect(basis.comparable_eur_per_m2.n).toBe(1);
  expect(await call('market_insights', { district })).toMatchObject({ tracked: 1, active: 1 });
  expect((await call('district_history', { district, months: 1 })).months[0].taken).toBe(0);
  const publicAd = await request.get('/api/listings/' + newer);
  expect(publicAd.status()).toBe(404);
});

test('benchmark includes both decimal area boundaries and excludes their neighbours', async ({ market: { add, call } }) => {
  const args = { district: '1010', area_m2: 63, asking_price_eur: 315000 };
  const before = (await call('benchmark_apartment', args)).comparable_eur_per_m2.n;
  await add([53.549, 53.55, 72.45, 72.451].map(area_m2 => ({ area_m2 })));
  expect((await call('benchmark_apartment', args)).comparable_eur_per_m2.n).toBe(before + 2);
});

test('co-op search offers direct provider links without forwarding aggregator or private ad URLs', async ({ market: { add, call } }) => {
  const ad = { is_genossenschaft: true, buyable: false, price_total: 888, rooms: 12 };
  const provider = 'https://www.gesiba.at/immobilien/wohnungen/detail?objektnummer=010002250110148';
  const index = 'https://mygewo.at/genossenschaftswohnungen/angebot/';
  const ids = await add([
    { ...ad, url: index + '1', builder_url: provider + '#secret' },
    { ...ad, url: 'https://www.oevw.at/suche/6127' },
    { ...ad, url: index + '2', builder_url: 'https://redirect.mygewo.at/angebot' },
    { ...ad, url: index + '3', builder_url: 'https://secret@www.gesiba.at/listing' },
    { ...ad, url: index + '4', builder_url: 'https://www.gesiba.at.invalid/secret' },
    { ...ad, url: index + '5', builder_url: 'https://www.nhg.at/Projekte/Details/?id=https://mygewo.at/secret' },
    { ...ad, coop_kind: 'private_transfer', builder_url: provider, own_funds: 15360, monthly_rent_eur: 811 },
    { ...ad, coop_kind: 'private_transfer', url: 'https://www.willhaben.at/iad/immobilien/d/eigentumswohnung/wien/haus-123' },
  ]);
  const args = { districts: ['1010'], min_rooms: 12 };
  const result = await call('search_coops', args);
  expect(result.listings).toContainEqual(expect.objectContaining({
    listing: 'https://immo-wien.xyz/dashboard/listings/' + ids[0], provider_url: provider,
  }));
  expect(result.listings.filter((row: Document) => row.provider_url)).toHaveLength(2);
  expect(JSON.stringify(result)).not.toMatch(/mygewo|secret/);
  const transfers = await call('search_coops', { ...args, source: 'private_transfer' });
  expect(transfers.listings).toMatchObject([{ contribution_eur: 15360, monthly_rent_eur: 811 }]);
  expect(JSON.stringify(transfers)).not.toMatch(/gesiba|fixture.invalid/);
});

for (const source of ['builder', 'private_transfer']) {
  test(`co-op pages reach every ${source} offer, including ties, missing photos and undisclosed rents`, async ({ market: { add, call } }) => {
    const transfer = source === 'private_transfer';
    const ad = { is_genossenschaft: true, buyable: false, own_funds: 0, rooms: 12, price_total: 888,
      ...(transfer && { coop_kind: source, monthly_rent_eur: 888 }) };
    const ids = await add([
      ...Array.from({ length: 26 }, (_, i) => i % 2 ? ad : { ...ad, image_url: null }),
      ...(transfer ? [{ ...ad, price_total: 19000, monthly_rent_eur: null }] : []),
      { ...ad, listing_status: 'taken' },
    ]);
    const filters = { source, districts: ['1010'], min_rooms: 12 };
    const args = { ...filters, limit: 25 };
    const total = transfer ? 27 : 26;
    expect((await call('compare_coops', filters)).listings).toBe(total);
    const first = await call('search_coops', args);
    expect(first).toMatchObject({ matched_listings: total, offset: 0, next_offset: 25 });
    const last = await call('search_coops', { ...args, offset: first.next_offset });
    expect(last).toMatchObject({ matched_listings: total, offset: 25, next_offset: null });
    const all = [...first.listings, ...last.listings];
    const expected = [...ids.slice(0, 26).reverse(), ...ids.slice(26, total)];
    expect(all.map(item => item.listing.split('/').pop())).toEqual(expected.map(String));
    expect(all.at(-1).monthly_rent_eur).toBe(transfer ? null : 888);
    await add([{ ...ad, own_funds: null }]); // An undisclosed contribution must still fail the zero cap.
    expect(await call('search_coops', { ...args, offset: total, max_monthly_rent_eur: 888, max_contribution_eur: 0 }))
      .toMatchObject({ matched_listings: 26, next_offset: null, listings: [] });
  });
}

test('price cuts count all reductions and break ties by ID at the 25th result', async ({ market: { add, call } }) => {
  const discounts = Array.from({ length: 75 }, (_, i) => 1 + (i * 7) % 10);
  const previous = { price_history: [{ price_total: 400000 }] };
  const ids = await add([
    ...discounts.map(pct => ({ ...previous, price_total: 400000 - pct * 4000 })),
    { ...previous, price_total: 400000 }, { ...previous, price_total: 410000 }, {},
  ]);
  const result = await call('price_cuts', { districts: ['1010'] });
  expect(result).toMatchObject({ matched_listings: 78, listings_with_previous_price: 77, reduced_listings: 75 });
  const expected = discounts.map((pct, i) => ({ id: String(ids[i]), pct }))
    .sort((a, b) => b.pct - a.pct || a.id.localeCompare(b.id)).slice(0, 25);
  expect(result.largest_reductions.map((cut: Document) => ({
    id: cut.listing.split('/').at(-1), pct: cut.reduction_pct,
  }))).toEqual(expected);
});

test('a stable second page can reach approximate pins and price sorting is independent of precision', async ({ market: { add, call } }) => {
  const first = new Date('2025-11-30T12:00Z');
  const ids = await add([
    ...Array.from({ length: 25 }, () => ({ address: 'Schottengasse 1/5', price_total: 317000 })),
    { price_total: 300000, source_enum: 'willhaben', scores: { default: 49 }, score: 19,
      description: 'Verkäuferprovision: 3%', maklerprovision_pct: 3, first_scraped_at: first.getTime() / 1000 },
    { price_total: 300000, source: 'unknown private text', area_m2: 90, score: 55, first_scraped_at: first, first_seen_estimated: true },
  ]);
  const search = (args: object) => call('search_listings', { districts: ['1010'], ...args });
  const page = await search({ limit: 25 });
  expect(page).toMatchObject({ matched_listings: 27, verified_entrances: 25, next_offset: 25 });
  const last = await search({ offset: page.next_offset, limit: 25 });
  expect(last).toMatchObject({ next_offset: null, listings: [
    { listing_id: String(ids[25]), precision: 'district', coordinates: null, portal: 'willhaben', score: expect.any(Number),
      score_basis: 'location', commission_free: null, first_seen: first.toISOString(), eur_per_m2: 5000 },
    { listing_id: String(ids[26]), portal: null, score: null, score_basis: null, first_seen: null },
  ] });
  expect([...page.listings, ...last.listings].map(row => row.listing_id)).toEqual(ids.map(String));
  expect(JSON.stringify([page, last])).not.toMatch(/Private title|Schottengasse|unknown private text|fixture.invalid/);
  const cheap = await search({ sort: 'price_asc', min_price_eur: 300000, limit: 2 });
  expect(cheap.listings).toEqual(last.listings);
  expect((await search({ sort: 'price_desc', limit: 1 })).listings[0]).toEqual(page.listings[0]);
  expect((await search({ sort: 'area_desc', limit: 1 })).listings[0]).toEqual(last.listings[1]);
  expect(await search({ min_price_eur: 300001, limit: 25 })).toMatchObject({ matched_listings: 25, next_offset: null });
  expect(await search({ verified_only: true, offset: 25 })).toMatchObject({ matched_listings: 25, listings: [], next_offset: null });
});

test('large searches preserve location ordering and page every match', async ({ market: { add, call } }) => {
  const ids = await add([
    ...Array.from({ length: maxRanked + 1 }, (_, i) => ({ price_total: 200000 + i, address: 'Schottengasse 1' })),
    { price_total: 600 }, { price_total: 900000, listing_status: 'taken' },
  ]);
  const search = (args: object) => call('search_listings', { districts: ['1010'], ...args });
  const first = await search({ limit: 3 });
  expect(first).toMatchObject({ matched_listings: maxRanked + 1, verified_entrances: maxRanked + 1, sort: 'precision', next_offset: 3 });
  expect(first.note).toContain('same routes');
  const next = await search({ limit: 3, offset: first.next_offset });
  expect([...first.listings, ...next.listings].map((row: Document) => row.listing_id)).toEqual(ids.slice(0, 6).map(String));
  const last = await search({ sort: 'price_desc', offset: maxRanked });
  expect(last).toMatchObject({ next_offset: null, sort: 'price_desc', listings: [{ listing_id: String(ids[0]), precision: 'entrance' }] });
  expect(last.note).not.toContain('Too many');
  // Location filters need every pin, so they never take the shortcut.
  expect(await search({ verified_only: true, limit: 1 })).toMatchObject({ verified_entrances: maxRanked + 1, sort: 'precision' });
});

test('commission disclosures agree on the page and in the citywide filter', async ({ market: { add, call } }) => {
  const details = 'Wohnung mit Balkon und ruhigem Innenhof. '.repeat(80);
  const ids = await add([
    { description: details },
    { description: details + 'Diese Wohnung ist PROVISIONSFREI.' },
    { description: details + 'Käufercourtage entfällt.' },
    { description: details + 'Käufercourtage: 3 %', is_provisionsfrei: true },
    { description: details, maklerprovision_pct: 0 },
  ]);
  const page = await call('search_listings', { districts: ['1010'] });
  expect(page.listings.map((row: Document) => row.commission_free)).toEqual([null, true, true, null, true]);
  const free = await call('search_listings', { commission_free: true, min_price_eur: 300000, max_price_eur: 300000 });
  expect(free.listings.map((row: Document) => row.listing_id)).toEqual([ids[1], ids[2], ids[4]].map(String));
});

test('commission filtering precedes totals and pages across all three location groups', async ({ market: { add, call } }) => {
  const ids = await add(Array.from({ length: 87 }, (_, i) => ({
    price_total: 300000 + i, maklerprovision_pct: i < 27 ? 3 : 0,
    address: ['Schottengasse 1', 'Schottengasse', ''][i % 3],
  })));
  const search = (args: object) => call('search_listings', { districts: ['1010'], limit: 25, ...args });
  const unfiltered = await search({ sort: 'price_asc' });
  expect(unfiltered.listings.map((row: Document) => row.commission_free)).toEqual(Array(25).fill(null));
  const eligible = ids.slice(27).map(String);
  for (const sort of ['price_asc', 'precision']) {
    const found = [];
    for (const offset of [0, 25, 50]) {
      const data = await search({ commission_free: true, offset, sort });
      expect(data).toMatchObject({ candidates: 60, verified_entrances: 20, matched_listings: 60,
        next_offset: offset < 50 ? offset + 25 : null });
      expect(data.listings.every((row: Document) => row.commission_free === true)).toBe(true);
      found.push(...data.listings.map((row: Document) => row.listing_id));
    }
    const byPrecision = [0, 1, 2].flatMap(rank => eligible.filter((_, i) => i % 3 === rank));
    expect(found).toEqual(sort === 'precision' ? byPrecision : eligible);
  }
  expect(await search({ commission_free: true, offset: 1000000 })).toMatchObject({
    matched_listings: 60, next_offset: null, listings: [],
  });
  const benchmark = await call('benchmark_apartment', { district: '1010', area_m2: 60, asking_price_eur: 300000 });
  expect(benchmark.comparable_eur_per_m2.n).toBe(87);
  expect((await call('price_cuts', { districts: ['1010'] })).listings_with_previous_price).toBe(0);
});

test('district yield uses the same explicit gross rent assumption as the listing', async ({ market: { add, call }, request }) => {
  await add([{}]);
  const comparison = await call('compare_districts', { districts: ['1010'] });
  const rent = await (await request.get('/api/rent-estimate?area_m2=60&price_total=300000&bezirk=1010')).json();
  expect(comparison.districts[0]).toMatchObject({
    yield_basis: 'district_rent_model', estimated_yield_pct: { n: 1, median: rent.gross_yield_pct }, assumed_monthly_rent_eur_per_m2: rent.rent_per_m2,
  });
  expect(comparison.yield_note).toMatch(/gross/i);
  await add([{ estimated_rental_yield_pct: 3.8 }]);
  const stored = await call('compare_districts', { districts: ['1010'] });
  expect(stored.districts[0]).toMatchObject({
    yield_basis: 'stored_estimates', estimated_yield_pct: { n: 1, median: 3.8 }, assumed_monthly_rent_eur_per_m2: null,
  });
});

test('U-Bahn distance uses the displayed metres and never an invented walking time or district centre', async ({ market: { add, call } }) => {
  await add([{ address: 'Schottengasse 1/5' }, {}, { coordinate_source: 'landmark', coordinates: { lat: 48.21, lon: 16.37 } }]);
  expect(await call('search_listings', { districts: ['1010'], max_ubahn_distance_m: 317 })).toMatchObject({
    matched_listings: 1, listings: [{ ubahn_walk_minutes: 6, transit: { metro: { distance_m: 317 } } }],
  });
  expect((await call('search_listings', { districts: ['1010'], max_ubahn_distance_m: 316 })).matched_listings).toBe(0);
  expect((await call('search_listings', { districts: ['1010'], max_ubahn_walk_minutes: 20 })).matched_listings).toBe(1);
  expect((await call('search_listings', { districts: ['1010'], max_ubahn_walk_minutes: 5 })).matched_listings).toBe(0);
});

test('history distinguishes gaps, publisher sales and withdrawals with unknown start dates', async ({ market: { add, call } }) => {
  const now = new Date();
  const taken_at = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 2, 20));
  const delisted_at = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 3, 5));
  const first_scraped_at = new Date(delisted_at.getTime() - 2 * 86400000);
  const prior = { delisted_at, republished_at: new Date(taken_at.getTime() - 3 * 86400000), price_at_removal: 240000 };
  const removed = { listing_status: 'taken', taken_at, processed_at: taken_at, first_scraped_at };
  await add([{ ...removed, offline_reason: 'sold', price_at_removal: 270000, relist_events: [prior] },
    { first_scraped_at, relist_events: [{ ...prior, reason: 'sold' }] },
    { ...removed, first_seen_estimated: true }, { ...removed, first_scraped_at: null }]);
  const data = await call('district_history', { district: '1010', months: 4 });
  expect(data.months).toMatchObject([
    { month: delisted_at.toISOString().slice(0, 7), taken: 2, reported_sold: 1,
      final_asking_eur_per_m2: { median: 4000 }, days_listed: { n: 2, median: 2 } },
    { month: taken_at.toISOString().slice(0, 7), taken: 3, reported_sold: 1,
      final_asking_eur_per_m2: { p25: 4750 }, days_listed: { n: 1, median: 3 } },
    { taken: 0, days_listed: { n: 0, median: null }, final_asking_eur_per_m2: { n: 0, median: null } },
    { month: now.toISOString().slice(0, 7), partial: true },
  ]);
});

test('history counts separate portal withdrawals even when no closing price is usable', async ({ market: { add, call } }) => {
  const now = new Date();
  const day = 86400000;
  const earlier = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 2, 10));
  const later = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 10));
  const sameHome = { listing_status: 'taken', address: 'Schottengasse 1', title: 'Same apartment' };
  const event = { delisted_at: later, republished_at: new Date(later.getTime() + day), reason: 'sold' };
  await add([
    { ...sameHome, source_enum: 'willhaben', taken_at: earlier },
    { ...sameHome, source_enum: 'wohnnet', taken_at: later },
    { first_scraped_at: new Date(later.getTime() - 4 * day), relist_events: [event] },
    { listing_status: 'taken', taken_at: later, price_at_removal: 30000000 },
    { listing_status: 'taken', taken_at: later, url: 'https://fixture.invalid/mietwohnungen/abc' },
    { listing_status: 'taken', taken_at: later, coop_source: 'bautraeger_direct' },
  ]);
  const { months } = await call('district_history', { district: '1010', months: 3 });
  expect(months).toMatchObject([
    { taken: 1, final_asking_eur_per_m2: { n: 1, median: 5000 } },
    { taken: 3, reported_sold: 1, days_listed: { n: 1, median: 4 }, final_asking_eur_per_m2: { n: 1, median: 5000 } },
    { taken: 0, partial: true },
  ]);
});

test('private transfers keep estimates and original shares out of contribution caps', async ({ market: { add, call }, page }) => {
  const ad = { title: 'TransferEstimateTest', coop_kind: 'private_transfer', rooms: 12, monthly_rent_eur: 600 };
  const source = 'https://www.willhaben.at/iad/immobilien/d/mietwohnungen/wien/wien-1010-innere-stadt/';
  const range = { min: 18000, max: 20000 };
  const comparable = { amount_eur: 4500, sample_size: 2 };
  const [id, , hidden, , original, , inferred] = await add([
    { ...ad, url: source + 'current-87650001/', own_funds: 13000, transfer_checked_at: new Date(1) },
    { ...ad, url: source + 'old-87650001/', processed_at: new Date(0), transfer_checked_at: new Date(),
      own_funds: null, contribution_estimate_eur: range },
    { ...ad, url: source + 'rent-to-own-87650002/', transfer_status: 'not_transfer' },
    { ...ad, url: source + 'single-87650003/', monthly_rent_eur: 629, contribution_estimate_eur: { min: 8000, max: 8000 } },
    { ...ad, url: source + 'flat-87650004/', monthly_rent_eur: 950, own_funds: 13000, transfer_checked_at: new Date(1) },
    { ...ad, url: source + 'alias-87650004/', processed_at: new Date(0), transfer_checked_at: new Date(),
      original_contribution_eur: 19000, monthly_rent_eur: 950 },
    { ...ad, url: source + 'inferred-87650005/', monthly_rent_eur: 960, own_funds: 25000, transfer_checked_at: new Date(1) },
    { ...ad, url: source + 'alias-87650005/', monthly_rent_eur: 960, processed_at: new Date(0), transfer_checked_at: new Date(),
      comparable_contribution: { ...comparable, raw: 'private ad text' } },
  ]);
  const filters = { source: 'private_transfer', districts: ['1010'], min_rooms: 12 };
  const result = await call('search_coops', filters);
  expect(result.listings).toMatchObject([
    { contribution_eur: null, contribution_estimate_eur: range },
    { contribution_eur: null, contribution_estimate_eur: { min: 8000, max: 8000 } },
    { contribution_eur: null, contribution_estimate_eur: null, original_contribution_eur: 19000 },
    { contribution_eur: null, contribution_estimate_eur: null, comparable_contribution: comparable },
  ]);
  expect(result.listings[3].comparable_contribution).toEqual({ ...comparable, confidence: 'low' });
  expect(result.note).toContain('low-confidence estimate based on similar listings');
  expect((await call('search_coops', { ...filters, max_contribution_eur: 25000 })).matched_listings).toBe(0);
  expect((await call('compare_coops', filters)).districts[0].upfront_funds_eur.n).toBe(0);
  expect((await page.request.get('/api/listings/' + hidden)).status()).toBe(404);
  await page.goto('/dashboard/listings/' + id);
  await expect(page.getByText('Est. €18,000–€20,000', { exact: true })).toBeVisible();
  await page.goto('/dashboard/listings/' + original);
  await expect(page.getByText('Original share €19,000', { exact: true })).toBeVisible();
  await page.goto('/dashboard/listings/' + inferred);
  const basis = 'Based on 2 comparable listings · Low confidence';
  await expect(page.getByText('Est. €4,500', { exact: true })).toBeVisible();
  await expect(page.getByText(basis)).toBeVisible();
  await page.goto('/coop/private?q=TransferEstimateTest');
  await expect(page.getByTestId('private-item')).toHaveCount(4);
  await expect(page.getByTestId('private-item').filter({ hasText: basis })).toContainText('Est. €4,500 upfront');
  await expect(page.getByText('Est. €8,000 upfront')).toBeVisible();
  await expect(page.getByText('Est. €18,000–€20,000 upfront')).toBeVisible();
  await expect(page.getByText('Original share €19,000', { exact: true })).toBeVisible();
  const previous = page.locator('a[href="/dashboard/listings/' + original + '"]');
  const modelled = page.locator('a[href="/dashboard/listings/' + inferred + '"]');
  await page.goto('/coop/vienna');
  await expect(previous).toContainText('Original share €19,000');
  await expect(modelled).toContainText(basis);
  await page.goto('/de/genossenschaftswohnungen');
  const german = page.locator('a[href="/dashboard/listings/' + id + '"]');
  await expect(german).toContainText('ca. 18 000–20 000 €');
  await expect(previous).toContainText('Ursprünglich 19 000 €');
  await expect(modelled).toContainText('2 Vergleichsangebote · unsicher');
  await page.getByLabel('Eigenmittel bis (€)').fill('25000');
  await expect(german).toHaveCount(0);
  await expect(previous).toHaveCount(0);
  await expect(modelled).toHaveCount(0);
});

test('renamed Willhaben transfers count once before filtering, sorting and pagination', async ({ market: { add, call }, page }) => {
  const base = 'https://www.willhaben.at/iad/immobilien/d/mietwohnungen/wien/wien-1010-innere-stadt/';
  const ad = { title: 'TransferSlugTest', coop_kind: 'private_transfer', rooms: 12, image_url: null,
    monthly_rent_eur: 840, own_funds: 13000, transfer_checked_at: new Date() };
  const old = { ...ad, title: 'TransferSlugTest outdated', processed_at: 1700000000, transfer_checked_at: new Date(0), monthly_rent_eur: 600, own_funds: 0 };
  const [current, other] = await add([
    { ...ad, url: base + 'new-name-987654321/', transfer_checked_at: new Date(1), own_funds: 0 },
    { ...ad, url: base + 'new-name-987654322/', transfer_status: 'active' },
    // A recheck of an old URL confirmed the contribution and status, but no rent.
    { ...old, url: base + 'old-name-987654321', transfer_checked_at: new Date(), own_funds: 13000 },
    { ...old, url: base + 'old-name-987654323/' },
    { ...ad, url: base + 'new-name-987654323/', transfer_status: 'reserved' },
  ]);
  const filters = { source: 'private_transfer', districts: ['1010'], min_rooms: 12 };
  expect((await call('compare_coops', filters)).listings).toBe(2);
  const first = await call('search_coops', { ...filters, limit: 1 });
  expect(first).toMatchObject({ matched_listings: 2, next_offset: 1 });
  const last = await call('search_coops', { ...filters, limit: 1, offset: first.next_offset });
  expect([first, last].map(r => r.listings[0].listing.split('/').pop())).toEqual([String(other), String(current)]);
  expect((await call('search_coops', { ...filters, max_monthly_rent_eur: 700 })).matched_listings).toBe(0);
  expect((await call('search_coops', { ...filters, max_contribution_eur: 0 })).matched_listings).toBe(0);

  // A later 404 on an old slug doesn't withdraw the working URL.
  await add([{ ...old, url: base + 'gone-987654322/', transfer_status: 'expired', transfer_checked_at: new Date(), listing_status: 'taken' }]);
  expect((await call('compare_coops', filters)).listings).toBe(2);

  await page.goto('/dashboard/listings/' + current);
  await expect(page.getByText('€13,000', { exact: true })).toBeVisible();
  expect(await (await page.request.get('/api/listings/' + current)).json()).toMatchObject({ own_funds: 13000 });
  await page.goto('/coop/private?q=TransferSlugTest&sort=rent');
  await expect(page.getByTestId('private-count')).toHaveText('2 matches');
  await expect(page.getByTestId('private-item')).toHaveCount(2);
  await page.goto('/coop/private?q=TransferSlugTest+outdated');
  await expect(page.getByTestId('private-count')).toHaveText('0 matches');
});
