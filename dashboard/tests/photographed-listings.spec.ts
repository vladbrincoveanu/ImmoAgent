import { expect, test } from '@playwright/test';
import { coopOffers, seedListings } from './listings-fixture';

const listings = [null, '   ', '/missing.jpg', '/vienna-small.webp'].map((image_url, i) => ({
  _id: String(i),
  title: `Flat ${i}`,
  image_url,
  price_total: 250000 + i * 10000,
  area_m2: 60,
  rooms: 2,
  score: 60,
  bezirk: '1010',
  source_enum: 'willhaben',
  coordinates: { lat: 48.208, lon: 16.37 + i * .003 },
  coordinate_source: 'exact',
}));

test.beforeEach(async ({ page }) => {
  await page.route(/\/api\/listings\/(top|map)\?/, route => route.fulfill({ json: { listings } }));
  await page.route('**/missing.jpg', route => route.fulfill({ status: 404, body: '' }));
});

test('missing and failed photos leave no card or gap in purchase counts and averages', async ({ page }) => {
  await page.goto('/dashboard?sort=score_desc');
  await expect(page.locator('.listing-card')).toHaveCount(1);
  await expect(page.locator('.listing-card')).toContainText('Flat 3');
  await expect(page.getByRole('status')).toContainText('1 listing');
  await page.getByRole('button', { name: 'Market overview' }).click();
  const metrics = page.getByTestId('smart-insights').locator('strong');
  await expect(metrics.nth(0)).toHaveText('1');
  await expect(metrics.nth(1)).toHaveText('€280k');
});

for (const width of [1280, 390]) {
  test(`failed photos remove the matching map pins and results at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 });
    await page.goto('/dashboard/map?sort=score_desc');
    const cards = page.getByTestId('slim-listing-card');
    await expect(cards).toHaveCount(1);
    await expect(cards).toContainText('Flat 3');
    await expect(page.locator('.leaflet-marker-icon')).toHaveCount(1);
    await expect(page.locator('.leaflet-marker-icon')).toHaveAttribute('title', 'Flat 3');
    if (width < 768) {
      await page.getByTestId('layers-btn').click();
      await expect(page.getByTestId('layers-popover')).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(page.getByTestId('layers-popover')).toBeHidden();
      await cards.click();
      await expect(cards).toContainText('View details');
    } else {
      await expect(page.getByTestId('rail-count')).toHaveText('1 in view');
    }
  });
}

test.describe('co-op offers', () => {
  seedListings(coopOffers);

  test('mobile co-op filters stay usable alongside the feed switch', async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 800 });
    await page.goto('/coop');
    await page.getByRole('button', { name: 'Filters' }).click();
    await page.getByTestId('filter-rooms-min').fill('3');
    await page.getByTestId('filter-rent-500-749').click();
    await page.getByTestId('filter-apply').click();
    await expect(page.getByTestId('coop-item')).toHaveCount(1);
    await expect(page.getByTestId('coop-rent')).toContainText('€550');
    await expect(page.getByTestId('filter-rooms-min')).toHaveValue('3');
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360);
    await page.getByTestId('coop-tab-private').click();
    await expect(page.getByTestId('coop-private-page')).toBeVisible();
  });
});

test('load more keeps the first page and resets when the query changes', async ({ page }) => {
  const extra = { ...listings[3], _id: 'next', title: 'Flat on page two' };
  await page.route(/\/api\/listings\/top\?/, route => {
    const params = new URL(route.request().url()).searchParams;
    const next = params.get('offset') === '1';
    return route.fulfill({ json: { listings: next ? [listings[3], extra] : [listings[3]],
      nextOffset: next ? null : 1, inventoryTotal: 2 } });
  });
  await page.goto('/dashboard?sort=score_desc');
  await expect(page.getByRole('status')).toContainText('1 of 2 ads loaded');
  await page.getByRole('button', { name: 'Load more listings' }).click();
  await expect(page.locator('.listing-card')).toHaveCount(2);
  await expect(page.getByText('Flat on page two')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Load more listings' })).toHaveCount(0);
  await page.getByLabel('Max price (€)').fill('400000');
  await expect(page.locator('.listing-card')).toHaveCount(1);
  await expect(page.getByRole('status')).toContainText('1 of 2 ads loaded');
});
