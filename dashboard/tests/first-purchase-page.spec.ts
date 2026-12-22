import { expect, test } from '@playwright/test';
import { MongoClient } from 'mongodb';
import { randomUUID } from 'node:crypto';
import { freeListings } from '../lib/site';
import { proTest } from './pro-fixture';

for (const query of ['dest_lat=48.2&dest_lon=16.37&max_commute=15', 'unfinanceable=true']) {
  test('browser filters keep the full page for ' + query, async ({ page }) => {
    const search = page.waitForRequest(request => request.url().includes('/api/listings/top?'));
    await page.goto('/dashboard?' + query);
    expect(new URL((await search).url()).searchParams.get('limit')).toBe('100');
  });
}

proTest('the first 40 purchases are shared until Refresh, while filtered searches stay live', async ({ page, request, baseURL, browser }) => {
  const uri = process.env.MONGODB_URI || 'mongodb://127.0.0.1:27017/immo';
  test.skip(!baseURL?.includes('localhost') || !/^mongodb:\/\/(127\.0\.0\.1|localhost)[:/]/.test(uri), 'isolated database only');
  const client = await MongoClient.connect(uri);
  const homes = client.db('immo').collection('listings');
  const run = randomUUID();
  const top = async (query = '') => {
    const response = await request.get('/api/listings/top?' + query);
    expect(response.ok()).toBe(true);
    return response.json();
  };
  // Warm the same location-ranked cache as /dashboard before changing the ad.
  const defaults = 'sort=score_desc&ranking=location';
  try {
    const now = Date.now();
    const { insertedIds } = await homes.insertMany(Array.from({ length: 42 }, (_, i) => ({
      run, title: run + ' flat ' + i, url: baseURL + '/missing-' + run + '/' + i,
      score: 100, processed_at: new Date(now + 60000 - i * 1000), bezirk: '1010',
      area_m2: 75, rooms: 3, price_total: 300000, image_url: '/vienna-small.webp',
    })));
    await top('refresh=1');
    const first = await top(defaults);
    expect(first).toMatchObject({ total: 40, nextOffset: 40 });
    expect(first.listings[0]._id).toBe(String(insertedIds[0]));

    await homes.updateOne({ _id: insertedIds[0] }, { $set: { title: run + ' updated' } });
    // A new visitor gets the shared results with the page, even if the
    // listings API is unreachable from their browser.
    const requests: string[] = [];
    const guest = await browser.newPage({ baseURL, storageState: { cookies: [], origins: [] } });
    await guest.route('**/api/listings/top**', route => {
      requests.push(route.request().url());
      return route.abort();
    });
    // Device time can be behind the server that generated the snapshot.
    await guest.clock.setFixedTime(new Date(Date.now() - 2 * 60_000));
    await guest.goto('/dashboard');
    await expect(guest.locator('.listing-card')).toHaveCount(freeListings);
    await expect(guest.locator('.listing-card').first()).toContainText(run + ' flat 0');
    expect(requests).toEqual([]);
    await guest.close();

    // Pro loads the rest of the shared page.
    await page.clock.setFixedTime(new Date(Date.now() - 2 * 60_000));
    await page.goto('/dashboard');
    const cards = page.locator('.listing-card');
    await expect(cards).toHaveCount(40);
    await expect(cards.first()).toContainText(run + ' flat 0');
    const district = await top('district=1010');
    expect(district.listings[0].title).toBe(run + ' updated');

    await page.getByRole('button', { name: 'Load more listings' }).click();
    await expect(cards.nth(40)).toContainText(run + ' flat 40');
    await page.getByRole('button', { name: 'Refresh' }).click();
    await expect(cards.first()).toContainText(run + ' updated');
    await expect(cards).toHaveCount(40);
    const nav = page.getByRole('navigation', { name: 'Main' });
    const returnToListings = async () => {
      await nav.getByRole('link', { name: 'Co-op', exact: true }).click();
      await expect(page).toHaveURL(/\/coop$/);
      await nav.getByRole('link', { name: 'Listings', exact: true }).click();
    };
    await returnToListings();
    await expect(cards.first()).toContainText(run + ' updated');
    expect((await top(defaults)).listings[0].title).toBe(run + ' updated');
    await page.reload();
    await expect(cards.first()).toContainText(run + ' updated');

    // The local listing URL returns 404. A confirmed withdrawal evicts both page sizes.
    const small = await top(defaults + '&limit=20');
    expect(small).toMatchObject({ total: 20, nextOffset: 20 });
    await cards.first().click();
    const check = page.waitForResponse(response => response.url().endsWith('/' + insertedIds[0] + '/check'));
    await page.getByRole('button', { name: 'Check availability' }).click();
    expect(await (await check).json()).toEqual({ url_is_valid: false });
    await expect(page.getByText('Original listing unavailable')).toBeVisible();
    await page.keyboard.press('Escape');
    await returnToListings();
    await expect(cards.first()).toContainText(run + ' flat 1');
    await page.reload();
    await expect(cards.first()).toContainText(run + ' flat 1');
    for (const suffix of ['', '&limit=20']) {
      const fresh = await top(defaults + suffix);
      expect(fresh.listings[0]._id).toBe(String(insertedIds[1]));
    }

    // A long-idle or prefetched route must go back to the API after five minutes, with its homes on screen meanwhile.
    await homes.updateOne({ _id: insertedIds[1] }, { $set: { title: run + ' repriced' } });
    await page.clock.setFixedTime(new Date(Date.now() + 6 * 60_000));
    let release!: () => void;
    const held = new Promise<void>(resolve => { release = resolve; });
    await page.route('**/api/listings/top?*', async route => { await held; await route.continue(); });
    const live = page.waitForRequest(request => request.url().includes('/api/listings/top?'));
    await page.reload();
    await live;
    await expect(page.locator('.search-title')).toContainText('Updating');
    await expect(cards).toHaveCount(freeListings);
    await expect(cards.first()).toContainText(run + ' flat 1');
    await expect(page.getByTestId('recent-listings')).toHaveCount(0);
    await request.get('/api/listings/top?refresh=1');
    release();
    await expect(cards.first()).toContainText(run + ' repriced');
    await expect(cards).toHaveCount(40);
    await expect(page.locator('.search-title')).not.toContainText('Updating');

    // The homes are in the HTML, before any script loads. A filtered link must not show them.
    await page.route('**/_next/static/chunks/**', route => route.abort());
    await page.goto('/dashboard');
    await expect(cards).toHaveCount(freeListings);
    await page.goto('/dashboard?district=1020');
    await expect(page.getByRole('heading', { name: 'Vienna apartments' })).toBeVisible();
    await expect(cards).toHaveCount(0);
  } finally {
    await homes.deleteMany({ run });
    await client.close();
    await top('refresh=1');
  }
});
