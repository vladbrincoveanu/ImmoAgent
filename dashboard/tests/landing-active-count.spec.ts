import { test, expect } from '@playwright/test';
import { MongoClient } from 'mongodb';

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

test('landing page shows non-zero active listings for producer-shaped rows', async ({ page }) => {
  // Both co-op feeds accept missing photos. Purchases still require one.
  const expectedActive = await client!.db('immo').collection('listings').countDocuments({
    url_is_valid: { $ne: false },
    listing_status: { $ne: 'taken' },
    $nor: [{ coop_kind: 'private_transfer', transfer_status: 'reserved' }],
    $or: [{ is_genossenschaft: true }, { image_url: { $regex: /\S/ } }],
  });

  await page.goto('/');

  const stat = page.getByTestId('active-count');
  await expect(stat).toHaveText(expectedActive.toLocaleString('en-GB'));
  expect(expectedActive).toBeGreaterThan(0);
});

test('the source links say when listings were last scanned', async ({ page }) => {
  const runs = client!.db('immo').collection('scan_runs');
  const finished = new Date(Date.now() - 5 * 60000);
  await runs.insertMany([
    { fixture: FIXTURE_ID, started_at: new Date(finished.getTime() - 60000), finished_at: finished, kind: 'landing', ok: true },
    // A failed run is no proof that listings are current.
    { fixture: FIXTURE_ID, started_at: finished, finished_at: new Date(), kind: 'landing', ok: false },
  ]);
  try {
    await page.goto('/');
    const sources = page.getByRole('navigation', { name: 'Browse by source' });
    await expect(sources.locator('time')).toHaveText(/^Last scan for new listings [5-9] minutes ago$/);
    await expect(sources.locator('time')).toHaveAttribute('datetime', finished.toISOString());
    await page.goto('/de');
    await expect(page.getByRole('navigation', { name: 'Nach Quelle suchen' }).locator('time')).toHaveText(/^Letzte Suche nach neuen Angeboten vor [5-9] Minuten$/);

    // After a day without a successful scan the page makes no freshness claim.
    await runs.updateMany({ fixture: FIXTURE_ID, ok: true }, { $set: { finished_at: new Date(Date.now() - 25 * 3600000) } });
    await page.goto('/');
    await expect(sources).toBeVisible();
    await expect(sources.locator('time')).toHaveCount(0);
  } finally {
    await runs.deleteMany({ fixture: FIXTURE_ID });
  }
});

test('the homepage shows the area data, with a listed home at a verified entrance as the example', async ({ page }) => {
  test.skip(!client, 'needs MongoDB');
  const listings = client!.db('immo').collection('listings');
  const area = page.locator('#area');
  await page.goto('/');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Find a Vienna apartment and see what’s around it.');
  await expect(area.getByRole('heading', { level: 2 })).toHaveText('Check the area before you book a viewing');
  await expect(area).toContainText(/[\d,]{3,} supermarkets, \d+ pharmacies/);
  await expect(area.getByRole('link', { name: 'Air quality on a city map' })).toHaveAttribute('href', '/dashboard/location');
  await expect(area.getByRole('link', { name: 'Homes within a walk of your destination' }))
    .toHaveAttribute('href', /^\/dashboard\?dest_name=Stephansplatz.+max_commute=30$/);
  // The other fixtures give no address, so there is no entrance to measure from.
  await expect(area.getByRole('figure')).toHaveCount(0);

  const { insertedId } = await listings.insertOne({
    ...purchaseRow('area'), bezirk: '1100', address: 'Inzersdorfer Straße 60, 1100 Wien', rooms: 3, price_total: 389000,
  });
  try {
    await page.goto('/de');
    await expect(area.getByRole('heading', { level: 2 })).toHaveText('Prüf die Gegend, bevor du besichtigst');
    await expect(area.getByRole('figure')).toContainText(/3 Zimmer · 75 m² · €\s?389\.000/);
    await page.goto('/');
    const example = area.getByRole('figure');
    await expect(example).toContainText('3 rooms · 75 m² · €389,000');
    await expect(example.locator('dl div')).toHaveText(
      ['U-Bahn', 'Tram', 'Supermarket', 'Primary school', 'Pharmacy', 'Park'].map(label => new RegExp('^' + label + '.+\\d (m|km)$')));
    for (const width of [320, 375, 768, 1024, 1440]) {
      await page.setViewportSize({ width, height: 800 });
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
    }
    const link = example.getByRole('link', { name: 'Inzersdorfer Straße 60, 1100 Wien' });
    await expect(link).toHaveAttribute('href', '/dashboard/listings/' + insertedId);
    await link.click();
    await expect(page.getByRole('main').getByRole('heading', { level: 1 })).toHaveText('Landing fixture area');
  } finally {
    await listings.deleteOne({ _id: insertedId });
  }
});

test('the homepage skips repeated costs throughout the comparison rotation', async ({ page }) => {
  await page.goto('/#compare');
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
