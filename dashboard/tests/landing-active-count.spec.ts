import { test, expect } from './streamed-page';
import type { APIRequestContext } from '@playwright/test';
import { MongoClient } from 'mongodb';
import { homesWithin } from '../lib/budget-steps';
import { countHomes } from '../lib/landing-budget';
import { showLocation } from '../lib/site';

const URI = process.env.MONGODB_URI || 'mongodb://localhost:27017/immo';
const FIXTURE_ID = `${Date.now()}-${process.pid}`;
const FIXTURE_PREFIX = `https://fixture.invalid/landing-active/${FIXTURE_ID}/`;

// Producer-shaped rows: the scrapers insert WITHOUT `url_is_valid` (only
// invalidation sets `False`), and coop rows carry no `listing_status` either.
// The landing page's old `{ url_is_valid: true, taken: { $ne: true } }` count
// matched literally nothing against these — regressions here are exactly the
// "0+ Active listings despite N active co-op records" bug. See
// docs/AGENTS-style notes in coop-query.ts for the canonical active idiom.
function coopRow(suffix: string) {
  return {
    url: FIXTURE_PREFIX + suffix,
    title: `Landing fixture ${suffix}`,
    is_genossenschaft: true,
    buyable: false,
    coop_source: 'bautraeger_direct',
    source_enum: 'LANDING_FIXTURE',
    bezirk: '1220',
    area_m2: 75,
  };
}

function purchaseRow(suffix: string) {
  return {
    url: FIXTURE_PREFIX + suffix,
    image_url: '/vienna-small.webp',
    title: `Landing fixture ${suffix}`,
    source_enum: 'LANDING_FIXTURE',
    bezirk: '1220',
    area_m2: 75,
    processed_at: Math.floor(Date.now() / 1000),
    price_total: 300000,
    listing_status: 'active',
  };
}

function takenRow(suffix: string) {
  return {
    ...coopRow(suffix),
    listing_status: 'taken',
    url_is_valid: false,
  };
}

let client: MongoClient | undefined;

function comparisonRows() {
  // Fill the 24 most recent preview slots so unrelated inventory cannot change the pairs.
  const costs = [
    { bezirk: '1100', price_total: 595.34, own_funds: 16890 },
    { bezirk: '1220', price_total: 630.18, own_funds: 6662.91 },
    { bezirk: '1210', price_total: 693.01, own_funds: 28591.73 },
  ];
  return Array.from({ length: 24 }, (_, i) => ({
    ...coopRow('comparison-' + i), ...costs[i % costs.length], rooms: 2, processed_at: Date.now() / 1000 + 60,
  }));
}

// The homepage shares its details for five minutes. Clear them after adding rows a visitor would see later.
// Do not call this after removing or changing a home: the page must notice that itself.
async function showNewRows(request: APIRequestContext) {
  expect((await request.get('/api/listings/top?refresh=1')).ok()).toBe(true);
}

test.beforeAll(async () => {
  const nextClient = new MongoClient(URI);
  try {
    await nextClient.connect();
    client = nextClient;
    const listings = nextClient.db('immo').collection('listings');
    await listings.deleteMany({ url: { $regex: `^${FIXTURE_PREFIX}` } });
    await listings.insertMany([
      ...comparisonRows(),
      coopRow('coop'),
      purchaseRow('purchase'),
      { ...purchaseRow('no-photo'), price_total: 299000, image_url: '  ' },
      { ...purchaseRow('over-budget'), price_total: 450000 },
      { ...coopRow('private'), coop_kind: 'private_transfer', coop_source: 'willhaben' },
      takenRow('taken-explicit'),
    ]);
  } catch (error) {
    if (!client) await nextClient.close().catch(() => {});
    throw error;
  }
});

test.afterAll(async () => {
  const activeClient = client;
  client = undefined;
  if (!activeClient) return;
  try {
    await activeClient.db('immo').collection('listings')
      .deleteMany({ url: { $regex: `^${FIXTURE_PREFIX}` } });
  } finally {
    await activeClient.close().catch(() => {});
  }
});

test('every map count matches the search it opens', async ({ page, request }) => {
  const db = client!.db('immo');
  const listings = db.collection('listings');
  const sale = { ...purchaseRow('budget'), fixture: FIXTURE_ID, bezirk: '1130' };
  const variants = [
    { price_total: 90000 }, { price_total: 100000 }, { price_total: 100001 }, { price_total: 325000 }, { price_total: 1000001 },
    // Searches show homes like this unless the buyer picks the bank's own estimate (Auto).
    { price_total: 330000, title: 'Needs 40% down', estimated_down_pct: 40, bank_score_confidence: 'high' },
    // Required parking moves this home from the €375,000 step to €400,000.
    { price_total: 370000, description: 'Kaufpreis zzgl. Stellplatz € 20.000.' },
    { price_total: 210000, description: 'Die Wohnung ist unbefristet vermietet.' },
    { price_total: 220000, image_url: ' ' }, { price_total: 230000, title: 'Reserviert: Wohnung' },
    { price_total: 240000, price_on_request: true }, { price_total: 250000, listing_status: 'taken' },
    { price_total: 260000, property_id: FIXTURE_ID + 'same' }, { price_total: 260000, property_id: FIXTURE_ID + 'same' },
  ];
  await listings.insertMany(variants.map((row, i) => ({ ...sale, title: 'Budget fixture ' + i, ...row, url: FIXTURE_PREFIX + 'budget-' + i })));
  try {
    const counts = await countHomes(db);
    for (const [district, budget] of [['1130', 100000], ['1130', 125000], ['1130', 375000], ['1130', 400000], ['1130', 1000000], ['1220', 400000], ['', 400000]] as const) {
      const search = await request.get('/api/listings/top?ranking=location&max_price=' + budget + (district && '&district=' + district));
      expect(homesWithin(counts, budget, district), `${district || 'city'} up to ${budget}`).toBe((await search.json()).inventoryTotal);
    }
    expect(homesWithin(counts, 400000, '1130') - homesWithin(counts, 375000, '1130')).toBe(1);
    await page.goto('/');
    await page.locator('.budget select').selectOption('1130');
    await page.locator('.budget-go button').click();
    await expect(page.getByText('Needs 40% down').first()).toBeVisible();
  } finally {
    await listings.deleteMany({ fixture: FIXTURE_ID });
  }
});

test('the source links say when listings were last scanned', async ({ page, request }) => {
  const runs = client!.db('immo').collection('scan_runs');
  const finished = new Date(Date.now() - 5 * 60000);
  await runs.insertMany([
    { fixture: FIXTURE_ID, started_at: new Date(finished.getTime() - 60000), finished_at: finished, kind: 'landing', ok: true },
    // A failed run is no proof that listings are current.
    { fixture: FIXTURE_ID, started_at: finished, finished_at: new Date(), kind: 'landing', ok: false },
  ]);
  try {
    await showNewRows(request);
    await page.goto('/visit');
    const sources = page.getByRole('navigation', { name: 'Browse by source' });
    await expect(sources.locator('time')).toHaveText(/^Last scan for new listings [5-9] minutes ago$/);
    await expect(sources.locator('time')).toHaveAttribute('datetime', finished.toISOString());
    await page.goto('/de/visit');
    await expect(page.getByRole('navigation', { name: 'Nach Quelle suchen' }).locator('time')).toHaveText(/^Letzte Suche nach neuen Angeboten vor [5-9] Minuten$/);

    // After a day without a successful scan the page makes no freshness claim.
    await runs.updateMany({ fixture: FIXTURE_ID, ok: true }, { $set: { finished_at: new Date(Date.now() - 25 * 3600000) } });
    await showNewRows(request);
    await page.goto('/visit');
    await expect(sources).toBeVisible();
    await expect(sources.locator('time')).toHaveCount(0);
  } finally {
    await runs.deleteMany({ fixture: FIXTURE_ID });
  }
});

test('a buyer can verify the asking price, change the deposit and take the same figures to the listing', async ({ page, request }) => {
  const listings = client!.db('immo').collection('listings');
  const sale = { ...purchaseRow('history'), source_enum: 'willhaben', bezirk: '1100', property_id: FIXTURE_ID,
    address: 'Inzersdorfer Straße 60, 1100 Wien', rooms: 3, area_m2: 80, price_total: 390000,
    condition: 'Sanierungsbedürftig', description: 'Kaufpreis zzgl. Stellplatz € 10.000. Bestandsfrei.',
    first_scraped_at: new Date('2026-03-26T14:00:00Z'),
    price_history: [{ price_total: 410000, recorded_at: new Date('2026-03-29T22:30:00Z') }],
  };
  const { insertedIds } = await listings.insertMany([
    sale,
    // The more recent publisher for this home has no history. A different home has unpriced parking.
    { ...sale, url: FIXTURE_PREFIX + 'unchanged', source_enum: 'derstandard', price_history: [],
      processed_at: sale.processed_at + 1 },
    { ...sale, property_id: FIXTURE_ID + '-other', url: FIXTURE_PREFIX + 'unclear', price_total: 375000,
      description: 'Stellplatz verpflichtend zu kaufen.' },
    { ...sale, url: FIXTURE_PREFIX + 'withdrawn', listing_status: 'taken' },
    { ...sale, title: 'Estimated price', url: FIXTURE_PREFIX + 'estimate', price_is_estimated: true },
  ]);
  const example = page.locator('#example');
  try {
    await showNewRows(request);
    await page.goto('/visit');
    await expect(example.getByRole('heading', { level: 2 })).toContainText('€20,000 price cut in Favoriten');
    await expect(example.getByRole('link', { name: /Willhaben/ })).toHaveAttribute('href', sale.url);
    await expect(example.locator('time').first()).toHaveText('26 Mar 2026');
    await expect(example).toContainText('30 Mar 2026');
    await expect(example).toContainText('€410,000');
    await expect(example).toContainText('€390,000');
    await expect(example).toContainText('€10,000');
    await expect(example).not.toContainText(/fixed-term tenancy/);
    await expect(example).toContainText('Needs renovation');
    await expect(example).toContainText('€86,069');
    const deposit = example.getByRole('slider', { name: /Down payment/ });
    await deposit.press('ArrowRight');
    await expect(deposit).toHaveValue('15');
    await expect(example).toContainText('€105,781');
    const buyer = example.getByRole('link', { name: /Adjust/ });
    await expect(buyer).toHaveAttribute('href', '/buyer-check?ltv=85&rate=4.3&listing=' + insertedIds[0]);
    await buyer.click();
    await expect(page.getByLabel('Financed (%)')).toHaveValue('85');
    await expect(page.getByText('€105,781', { exact: true })).toBeVisible();
    await page.goto('/de/visit');
    await expect(example).toContainText('Preisverlauf');
    await expect(example).toContainText('Sanierungsbedürftig');
    await expect(example).toContainText(/20\.000\s?€/);
    await expect(example).toContainText(/86\.069\s?€/);
    await expect(example.getByRole('slider', { name: /Eigenmittel/ })).toBeVisible();
    await page.goto('/visit');
    await example.getByRole('button', { name: /Explore this listing/ }).click();
    const dialog = page.getByRole('dialog', { name: 'Property details' });
    await expect(dialog.getByText('Price history')).toBeVisible();
    await expect(dialog.getByTestId('financing-estimate')).toContainText('€86,069');
    await dialog.getByRole('button', { name: 'Market', exact: true }).click();
    await expect(dialog.getByRole('region', { name: 'Market' }).getByTestId('price-comparison')).toBeInViewport();
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    await expect(example.getByRole('button', { name: /Explore this listing/ })).toBeFocused();

    await listings.deleteOne({ _id: insertedIds[2] });
    await listings.updateOne({ _id: insertedIds[0] }, { $set: {
      price_total: 430000, description: 'Stellplatz verpflichtend zu kaufen.',
    } });
    await page.reload();
    await expect(example.getByRole('heading', { level: 2 })).toContainText('€20,000 price rise');
    await expect(example).toContainText('The total price is unclear');
    await expect(example.getByRole('slider')).toHaveCount(0);

    // A scraper marks it as withdrawn. Neither language may show it, unless the whole page is shared.
    await page.goto('/de/visit');
    await expect(example.getByRole('link', { name: /Willhaben/ })).toHaveAttribute('href', sale.url);
    await listings.updateOne({ _id: insertedIds[0] }, { $set: { listing_status: 'taken', url_is_valid: false } });
    for (const path of ['/de/visit', '/visit']) {
      await page.goto(path);
      await expect(page.locator('#area')).toBeVisible();
      await expect(page.locator(`a[href="${sale.url}"]`)).toHaveCount(0);
    }
  } finally {
    await listings.deleteMany({ _id: { $in: Object.values(insertedIds) } });
  }
});

test('the homepage shows the area data, with a listed home at a verified entrance as the example', async ({ page, request }) => {
  test.skip(!client, 'needs MongoDB');
  const listings = client!.db('immo').collection('listings');
  const area = page.locator('#area');
  await page.goto('/visit');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Where can you buy in Vienna for €400,000?');
  await expect(area.getByRole('heading', { level: 2 })).toHaveText('Check the area before you book a viewing');
  await expect(area).toContainText(/[\d,]{3,} supermarkets, \d+ pharmacies/);
  await expect(page.locator('a[href="/dashboard/location"]')).toHaveCount(showLocation ? 2 : 0);
  await expect(area.getByRole('link', { name: 'Homes within a walk of your destination' }))
    .toHaveAttribute('href', /^\/dashboard\?dest_name=Stephansplatz.+max_commute=30$/);
  // The other fixtures give no address, so there is no entrance to measure from.
  await expect(area.getByRole('figure')).toHaveCount(0);
  await expect(page.locator('#example')).toHaveCount(0);
  await expect(page.getByRole('link', { name: 'Try the buyer calculator' })).toHaveAttribute('href', '/buyer-check');

  const { insertedId } = await listings.insertOne({
    ...purchaseRow('area'), bezirk: '1100', address: 'Inzersdorfer Straße 60, 1100 Wien', rooms: 3, price_total: 389000,
  });
  try {
    await showNewRows(request);
    await page.goto('/de/visit');
    await expect(area.getByRole('heading', { level: 2 })).toHaveText('Prüf die Gegend, bevor du besichtigst');
    await expect(area.getByRole('figure')).toContainText(/3 Zimmer · 389\.000\s€/);
    await page.goto('/visit');
    await expect(page.locator('#example')).toContainText('No price changes recorded');
    const example = area.getByRole('figure');
    await expect(example).toContainText('3 rooms · €389,000');
    await expect(example.locator('dl div')).toHaveCount(6);
    for (const label of ['U-Bahn', 'Tram', 'Supermarket', 'Primary school', 'Pharmacy', 'Park']) {
      await expect(example.locator('dl div').filter({ hasText: new RegExp('^' + label) })).toHaveText(/\d (m|km)$/);
    }
    const link = example.getByRole('link', { name: 'Inzersdorfer Straße 60, 1100 Wien' });
    await expect(link).toHaveAttribute('href', '/dashboard/listings/' + insertedId);
    await link.click();
    await expect(page.getByRole('main').getByRole('heading', { level: 1 })).toHaveText('Landing fixture area');
  } finally {
    await listings.deleteOne({ _id: insertedId });
  }
});

test('the homepage skips repeated costs throughout the comparison rotation', async ({ page, request }) => {
  await showNewRows(request);
  await page.goto('/visit#compare');
  await expect(page.getByRole('heading', { name: 'Compare two co-ops' })).toBeInViewport();
  const next = page.getByRole('button', { name: 'Compare another pair' });
  const first = page.getByText('The monthly rents differ by €34.84. The upfront contributions differ by €10,227.09.');
  await expect(first).toBeVisible();
  await next.click();
  await expect(page.getByText('The monthly rents differ by €62.83. The upfront contributions differ by €21,928.82.')).toBeVisible();
  await next.click();
  await expect(first).toBeVisible();
});

test('photo and budget filters apply before the list and map result limits', async ({ request }) => {
  for (const endpoint of ['top', 'map']) {
    const response = await request.get(`/api/listings/${endpoint}?district=1220&max_price=300000&sort=price_desc&limit=1`);
    expect(response.ok()).toBe(true);
    const { listings } = await response.json();
    expect(listings).toHaveLength(1);
    expect(listings[0].price_total).toBe(300000);
    const cheaper = await request.get(`/api/listings/${endpoint}?district=1220&max_price=300000&sort=price_asc&limit=1`);
    expect((await cheaper.json()).listings[0].url).toBe(FIXTURE_PREFIX + 'purchase');
  }
});
