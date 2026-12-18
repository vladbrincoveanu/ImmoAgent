import { expect, test } from '@playwright/test';
import { MongoClient } from 'mongodb';
import { randomUUID } from 'node:crypto';

for (const query of ['dest_lat=48.2&dest_lon=16.37&max_commute=15', 'unfinanceable=true']) {
  test('browser filters keep the full page for ' + query, async ({ page }) => {
    const search = page.waitForRequest(request => request.url().includes('/api/listings/top?'));
    await page.goto('/dashboard?' + query);
    expect(new URL((await search).url()).searchParams.get('limit')).toBe('100');
  });
}

test('the first 40 purchases are shared until Refresh, while filtered searches stay live', async ({ page, request, baseURL }) => {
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
  const defaults = 'unfinanceable=false';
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
    expect((await top(defaults)).listings[0].title).toBe(run + ' updated');

    // The local listing URL returns 404. A confirmed withdrawal evicts both page sizes.
    const small = await top(defaults + '&limit=20');
    expect(small).toMatchObject({ total: 20, nextOffset: 20 });
    const check = await request.post('/api/listings/' + insertedIds[0] + '/check');
    expect(await check.json()).toEqual({ url_is_valid: false });
    for (const suffix of ['', '&limit=20']) {
      const fresh = await top(defaults + suffix);
      expect(fresh.listings[0]._id).toBe(String(insertedIds[1]));
    }
  } finally {
    await homes.deleteMany({ run });
    await client.close();
    await top('refresh=1');
  }
});
