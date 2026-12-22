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
  const defaults = 'unfinanceable=false&sort=score_desc&ranking=location';
  try {
    const now = Date.now();
    const { insertedIds } = await homes.insertMany(Array.from({ length: 42 }, (_, i) => ({
      run, title: run + ' flat ' + i, url: baseURL + '/missing-' + run + '/' + i,
      score: 100, processed_at: new Date(now + 60000 - i * 1000), bezirk: '1010',
      estimated_down_pct: i === 41 ? 50 : 20, bank_score_confidence: 'high',
      area_m2: 75, rooms: 3, price_total: 300000, image_url: '/vienna-small.webp',
    })));
    // Put an ad the dashboard normally hides ahead of all 41 eligible homes.
    await homes.updateOne({ _id: insertedIds[41] }, { $set: { processed_at: new Date(now + 61000) } });
    await top('refresh=1');
    expect((await top()).listings[0]._id).toBe(String(insertedIds[41]));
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
    const district = await top('district=1010&unfinanceable=false');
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

    // A long-idle or prefetched route must go back to the API after five minutes.
    await page.clock.setFixedTime(new Date(Date.now() + 6 * 60_000));
    const live = page.waitForRequest(request => request.url().includes('/api/listings/top?'));
    await page.reload();
    await live;
    await expect(cards.first()).toContainText(run + ' flat 1');
  } finally {
    await homes.deleteMany({ run });
    await client.close();
    await top('refresh=1');
  }
});
