import { test, expect } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { MongoClient } from 'mongodb';

test('profile selector is available in the filter panel', async ({ page }) => {
  await page.goto('/dashboard');
  await page.waitForLoadState('networkidle');
  await page.getByRole('button', { name: 'Open filters' }).click();
  const selector = page.locator('[data-testid="profile-selector"]');
  await expect(selector).toBeVisible();
  await expect(selector).toHaveValue('default');
});

test('switching profile updates URL and selector value', async ({ page }) => {
  await page.goto('/dashboard');
  await page.waitForLoadState('networkidle');
  await page.getByRole('button', { name: 'Open filters' }).click();
  await page.selectOption('[data-testid="profile-selector"]', 'owner_occupier');
  await page.getByRole('button', { name: 'Apply filters' }).click();
  await page.waitForURL(/profile=owner_occupier/);
  await page.getByRole('button', { name: 'Open filters' }).click();
  await expect(page.locator('[data-testid="profile-selector"]')).toHaveValue('owner_occupier');
});

test('profile URL param persists across refresh', async ({ page }) => {
  await page.goto('/dashboard?profile=urban_professional');
  await page.getByRole('button', { name: 'Open filters' }).click();
  await expect(page.locator('[data-testid="profile-selector"]')).toHaveValue('urban_professional');
  await page.reload();
  await expect(page).toHaveURL(/profile=urban_professional/);
  await page.getByRole('button', { name: 'Open filters' }).click();
  await expect(page.locator('[data-testid="profile-selector"]')).toHaveValue('urban_professional');
});

test('invalid profile in URL falls back to default', async ({ page }) => {
  await page.goto('/dashboard?profile=garbage');
  await page.waitForLoadState('networkidle');
  await page.getByRole('button', { name: 'Open filters' }).click();
  await expect(page.locator('[data-testid="profile-selector"]')).toHaveValue('default');
});

test('list, map and details use the selected score before paging', async ({ page, request, baseURL }) => {
  const uri = process.env.MONGODB_URI || 'mongodb://127.0.0.1:27017/immo';
  test.skip(!baseURL?.includes('localhost') || !/^mongodb:\/\/(127\.0\.0\.1|localhost)[:/]/.test(uri), 'local fixtures only');
  const db = await MongoClient.connect(uri);
  const homes = db.db('immo').collection('listings');
  const run = randomUUID();
  // One time for every home, so equal scores always sort the same way.
  const now = new Date();
  // The scraper ran as Owner-Occupier. Sorting by the old score hides the switch.
  const home = (name: string, price: number, score: number, scores?: Record<string, number>) => ({
    run, title: run + ' ' + name, url: 'https://fixture.invalid/' + run + '/' + name, bezirk: '1010',
    processed_at: now, area_m2: 40, rooms: 2, price_total: price, image_url: '/vienna-small.webp',
    address: 'Schottengasse 1, 1010 Wien', score, scores,
  });
  const search = 'district=1010&max_price=50000';
  try {
    const { insertedIds } = await homes.insertMany([
      { ...home('balanced', 42000, 50, { default: 98, owner_occupier: 50, retiree: 73 }), scores_version: 2 },
      home('modern', 48000, 95, { default: 60, owner_occupier: 95, retiree: 99 }),
      home('legacy', 41000, 80),
      home('zero', 44000, 90, { default: 0, owner_occupier: 0 }),
    ]);
    const ids = Object.values(insertedIds).map(String);
    for (const feed of ['top', 'map']) {
      const results = async (filters: string) => {
        const response = await request.get('/api/listings/' + feed + '?' + search + filters);
        expect(response.ok()).toBe(true);
        return response.json();
      };
      if (feed === 'top') {
        expect((await results('')).listings.map((row: { score: number }) => row.score)).toEqual([98, 80, 60, 0]);
      } else {
        // The map ranks by location, like the Listings page.
        const list = await (await request.get('/api/listings/top?ranking=location&' + search)).json();
        const order = (page: { listings: { _id: string; score: number }[] }) => page.listings.map(row => [row._id, row.score]);
        expect(order(await results(''))).toEqual(order(list));
      }
      // An old high-floor score must not outrank a home scored for lift access.
      expect((await results('&profile=retiree')).listings.map((row: { score: number }) => row.score)).toEqual([73, null, null, null]);
      expect((await results('&profile=retiree&min_score=70')).listings).toHaveLength(1);
      const owner = '&profile=owner_occupier';
      expect((await results(owner)).listings.map((row: { score: number }) => row.score)).toEqual([95, 50, 0, null]);
      // A focused pin must still satisfy the selected profile's minimum.
      const focus = feed === 'map' ? '&focus=' + ids[0] : '';
      const filtered = await results(owner + '&sort=price_asc&min_score=90&limit=1' + focus);
      expect(filtered.listings).toMatchObject([{ _id: ids[1], score: 95 }]);
      if (feed === 'top') expect(filtered).toMatchObject({ inventoryTotal: 1, nextOffset: null });
    }
    const stats = await (await request.get('/api/insights?' + search + '&profile=owner_occupier&min_score=90')).json();
    expect(stats).toMatchObject({ total: 1, avg_score: 95 });

    await page.goto('/dashboard?' + search + '&ltv=75');
    const first = page.locator('.listing-card').first();
    await expect(first).toContainText(run + ' balanced');
    await page.getByRole('button', { name: 'Open filters' }).click();
    const selector = page.getByLabel('Buyer profile');
    await selector.selectOption('owner_occupier');
    await expect(selector).toHaveAccessibleDescription(/newer homes/i);
    await page.getByRole('button', { name: 'Apply filters' }).click();
    await expect(first).toContainText(run + ' modern');
    await expect(first).toContainText('Score 95');
    await expect(page.getByText('Owner-Occupier', { exact: true })).toBeVisible();
    await page.getByLabel('Sort by').selectOption('price_asc');
    await expect(first).toContainText(run + ' legacy');
    await expect(first).toContainText('No profile score');
    await page.getByRole('button', { name: 'Rank by score' }).click();
    await expect(first).toContainText(run + ' modern');
    await first.click();
    const modal = page.getByRole('dialog');
    await expect(modal.getByLabel('Key facts')).toContainText('Owner-Occupier');
    const full = modal.getByRole('link', { name: 'Full page' });
    await expect(full).toHaveAttribute('href', /ltv=75.*profile=owner_occupier/);
    await page.goto((await full.getAttribute('href'))!);
    const overview = page.getByRole('region', { name: 'Listing overview' });
    await expect(overview).toContainText('Owner-Occupier');
    await expect(overview).toContainText('95/100');
    await expect(overview.getByRole('link', { name: 'Back to Dashboard' })).toHaveAttribute('href', /profile=owner_occupier/);

    await page.getByRole('link', { name: 'Show on map' }).click();
    await expect(page.getByTestId('selected-card')).toContainText(run + ' modern');
    await expect(page.getByLabel('Buyer profile')).toHaveValue('owner_occupier');

    await page.goto('/dashboard/map?' + search + '&min_score=35');
    const mapFirst = page.getByTestId('slim-listing-card').first();
    await expect(mapFirst).toHaveAttribute('data-id', ids[0]);
    await page.getByLabel('Buyer profile').selectOption('owner_occupier');
    await expect(mapFirst).toHaveAttribute('data-id', ids[1]);
    const coop = page.waitForRequest(r => r.url().includes('/api/listings/map?') && r.url().includes('genossenschaft=true'));
    await page.getByTestId('genossenschaft-btn').click();
    expect((await coop).url()).not.toMatch(/profile=|min_score=/);
    await expect(page.getByLabel('Buyer profile')).toHaveCount(0);
    await expect(page.getByTestId('rail-sort')).toHaveValue('date_desc');
    await page.getByTestId('genossenschaft-btn').click();
    await expect(page.getByTestId('rail-sort')).toHaveValue('score_desc');
    await expect(page.getByLabel('Buyer profile')).toHaveValue('owner_occupier');
    await expect(page).toHaveURL(/min_score=35/);
    await expect(mapFirst).toHaveAttribute('data-id', ids[1]);
  } finally {
    await homes.deleteMany({ run });
    await db.close();
  }
});
