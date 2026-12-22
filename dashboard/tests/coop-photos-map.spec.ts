import { test, expect } from '@playwright/test';
import { MongoClient } from 'mongodb';

// Keep these isolated from scraped listings and clean up after the suite.
const URI = process.env.MONGODB_URI || 'mongodb://localhost:27017/immo';
const FIXTURE_PREFIX = 'https://fixture.invalid/coop-photos-map/';
const IMAGE_URL = '/icon.svg';
const BROKEN_IMAGE_URL = 'https://unresolvable.invalid/gone.jpg';

// A rent, not a purchase price — the exact shape that the map's purchase-tuned
// €/m² band used to reject (945 / 70 ≈ €13/m²).
const RENT = 945;

function coopDoc(suffix: string, extra: Record<string, unknown>) {
  return {
    url: FIXTURE_PREFIX + suffix,
    title: `Fixture co-op ${suffix}`,
    address: `Fixturegasse ${suffix}, 1220 Wien`,
    bezirk: '1220',
    rooms: 3,
    area_m2: 70.09,
    price_total: RENT,
    own_funds: 8000,
    bautraeger: 'FixtureBau',
    builder_url: FIXTURE_PREFIX + suffix,
    special_features: ['Balkon'],
    is_genossenschaft: true,
    buyable: false,
    coop_source: 'bautraeger_direct',
    url_is_valid: true,
    listing_status: 'active',
    processed_at: Math.floor(Date.now() / 1000),
    coordinates: { lat: 48.2245, lon: 16.4356 },
    coordinate_source: 'exact',
    ...extra,
  };
}

let client: MongoClient;

test.beforeAll(async () => {
  client = new MongoClient(URI);
  await client.connect();
  const listings = client.db('immo').collection('listings');
  await listings.deleteMany({ url: { $regex: '^' + FIXTURE_PREFIX } });
  await listings.insertMany([
    coopDoc('with-photo', { image_url: IMAGE_URL }),
    coopDoc('no-photo', { image_url: null, coordinate_source: 'publisher' }),
    coopDoc('broken-photo', { image_url: BROKEN_IMAGE_URL,
      coordinate_source: 'publisher', coordinates: { lat: 48.21, lon: 16.432 } }),
    coopDoc('high-price', { image_url: IMAGE_URL, price_total: 350000 }),
  ]);
});

test.afterAll(async () => {
  await client.db('immo').collection('listings')
    .deleteMany({ url: { $regex: '^' + FIXTURE_PREFIX } });
  await client.close();
});

test('/coop renders a photo for a unit that has one', async ({ page }) => {
  await page.goto('/coop?bezirk=1220');
  const row = page.locator('[data-testid="coop-item"]', {
    hasText: 'Fixturegasse with-photo',
  });
  await expect(row).toBeVisible();
  const thumb = row.locator('[data-testid="coop-thumb"]');
  await expect(thumb).toHaveAttribute('src', IMAGE_URL);
  // The thumbnail must occupy real layout space, not collapse to a 0-px box.
  const box = await thumb.boundingBox();
  expect(box!.width).toBeGreaterThan(50);
  expect(box!.height).toBeGreaterThan(50);
});

test('/coop keeps offers and district totals when photos are missing or fail', async ({ page }) => {
  await page.route(BROKEN_IMAGE_URL, route => route.fulfill({ status: 404, body: '' }));
  await page.goto('/coop?q=FixtureBau');
  await expect(page.getByTestId('coop-thumb')).toHaveCount(2);
  for (const suffix of ['broken-photo', 'no-photo']) {
    const offer = page.getByTestId('coop-item').filter({ hasText: suffix });
    await expect(offer.locator('.coop-photo')).toHaveCount(0);
    await expect(offer.getByTestId('coop-rent')).toContainText('€945');
    await expect(offer.getByRole('link').first()).toHaveAttribute('href', FIXTURE_PREFIX + suffix);
  }
  await expect(page.getByTestId('coop-count')).toHaveText('4 matches');
  await expect(page.getByRole('button', { name: '1220 Donaustadt 4' })).toBeVisible();
});

for (const endpoint of ['top', 'map']) {
  test(`${endpoint} includes co-op rents with and without photos`, async ({ request }) => {
    const res = await request.get(`/api/listings/${endpoint}?genossenschaft=true&sort=score_desc&district=1220&max_price=1000`);
    expect(res.ok()).toBeTruthy();
    const body = await res.json();
    const urls = (body.listings as Array<{ url: string }>).map(l => l.url);
    expect(urls).toContain(FIXTURE_PREFIX + 'with-photo');
    expect(urls).toContain(FIXTURE_PREFIX + 'no-photo');
    expect(urls).not.toContain(FIXTURE_PREFIX + 'high-price');
  });
}

test('the co-op map applies the minimum rooms and area', async ({ request }) => {
  for (const [filter, count] of [['min_rooms=3&min_area=70', 1], ['min_rooms=3.5', 0], ['min_area=71', 0]] as const) {
    const { listings } = await (await request.get('/api/listings/map?genossenschaft=true&district=1220&' + filter)).json();
    expect((listings as { url: string }[]).filter(l => l.url === FIXTURE_PREFIX + 'with-photo')).toHaveLength(count);
  }
});

test('purchase map excludes co-op rentals', async ({ request }) => {
  const res = await request.get('/api/listings/map');
  expect(res.ok()).toBeTruthy();
  const body = await res.json();
  const urls = (body.listings as Array<{ url: string }>).map((l) => l.url);
  expect(urls).not.toContain(FIXTURE_PREFIX + 'with-photo');
});

test('purchase top endpoint excludes co-op rows even when their price looks like a purchase', async ({ request }) => {
  const res = await request.get('/api/listings/top?limit=100');
  expect(res.ok()).toBeTruthy();
  const body = await res.json();
  const urls = (body.listings as Array<{ url: string }>).map((l) => l.url);
  expect(urls).not.toContain(FIXTURE_PREFIX + 'high-price');
});

test('co-op map keeps monthly pins and selectable cards without a working photo', async ({ page }) => {
  await page.route(BROKEN_IMAGE_URL, route => route.fulfill({ status: 404, body: '' }));
  // Only the deliberately failed fixture image may emit a console error.
  const errors: string[] = [];
  page.on('console', (m) => {
    if (m.type() !== 'error') return;
    if (m.location()?.url?.includes('unresolvable.invalid')) return;
    errors.push(m.text());
  });

  // Armed BEFORE goto: the map fires its fetch during page load, so a listener
  // attached afterwards can miss the response entirely and hang.
  const mapResponse = page.waitForResponse(
    (r) => r.url().includes('/api/listings/map') && r.url().includes('genossenschaft=true') && r.ok(),
  );
  await page.goto('/dashboard/map?genossenschaft=true');
  await mapResponse;

  // €945 on a co-op pin is a monthly rent; without the suffix it reads as a
  // €945 apartment sitting next to €450k ones.
  await expect(page.locator('.leaflet-marker-icon[title="Fixture co-op no-photo"]')).toContainText('€945/mo');
  for (const suffix of ['no-photo', 'broken-photo']) {
    const card = page.getByTestId('slim-listing-card').filter({ hasText: 'Fixture co-op ' + suffix });
    await expect(card).toBeVisible();
    await expect(card.locator('.map-thumb')).toHaveCount(0);
  }
  await page.getByTestId('slim-listing-card').filter({ hasText: 'Fixture co-op no-photo' }).click();
  const selected = page.getByTestId('selected-card');
  await expect(selected).toContainText('Fixture co-op no-photo');
  await expect(selected.locator('img')).toHaveCount(0);
  expect(errors).toHaveLength(0);
});

test('a provider slideshow becomes a city view only for a verified entrance', async ({ page }) => {
  const artwork = 'https://mygewo.at/data/pub/prospect/img/interessentenweb_slider_1.png';
  const base = { bautraeger: 'AerialFixture', image_url: artwork, bezirk: '1100' };
  const listings = client.db('immo').collection('listings');
  const { insertedIds } = await listings.insertMany([
    coopDoc('entrance', { ...base, address: 'Inzersdorfer Straße 60, 1100 Wien' }),
    coopDoc('approximate', { ...base, address: '1100 Wien' }),
  ]);
  try {
    await page.route('https://maps.wien.gv.at/wmts/**', route =>
      route.fulfill({ path: 'public/vienna-small.webp', contentType: 'image/webp' }));
    await page.goto('/coop?q=AerialFixture');
    const rows = page.getByTestId('coop-item');
    await expect(rows).toHaveCount(2);
    await expect(rows.locator('img[src*="interessentenweb_slider"]')).toHaveCount(0);
    const exact = rows.filter({ hasText: 'Inzersdorfer Straße' });
    await expect(exact.getByText('Aerial view · Stadt Wien')).toBeVisible();
    await expect(rows.filter({ hasNotText: 'Inzersdorfer Straße' }).locator('img')).toHaveCount(0);
    await page.route('https://maps.wien.gv.at/wmts/**', route => route.fulfill({ status: 404 }));
    await page.reload();
    await expect(exact.locator('img')).toHaveCount(0);
    await expect(exact.getByTestId('coop-rent')).toContainText('€945');
  } finally {
    await listings.deleteMany({ _id: { $in: Object.values(insertedIds) } });
  }
});

test('upfront sorting considers older offers beyond the display limit and preserves zero', async ({ page }) => {
  const listings = client.db('immo').collection('listings');
  const offers = Array.from({ length: 201 }, (_, n) => coopDoc('contribution-' + n, {
    bautraeger: 'ContributionFixture', image_url: IMAGE_URL,
    bezirk: n === 200 ? '1130' : '1220', price_total: n === 0 ? 0 : RENT,
    processed_at: n + 1, own_funds: n === 200 ? null : n,
  }));
  const { insertedIds } = await listings.insertMany(offers);
  try {
    await page.goto('/coop?q=ContributionFixture&sort=capital');
    await expect(page.getByTestId('coop-count')).toContainText('201 matches · showing 200');
    await expect(page.getByRole('button', { name: '1130 Hietzing 1' })).toBeVisible();
    await expect(page.getByTestId('coop-rent').first()).toHaveText('Rent on request');
    await expect(page.getByTestId('coop-capital').first()).toHaveText('€0 upfront');
    await expect(page.getByTestId('coop-capital')).toHaveCount(200);
  } finally {
    await listings.deleteMany({ _id: { $in: Object.values(insertedIds) } });
  }
});
