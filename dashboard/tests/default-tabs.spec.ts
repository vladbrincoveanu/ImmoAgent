import { test, expect } from '@playwright/test';
import { MongoClient } from 'mongodb';
import { randomUUID } from 'node:crypto';

test('Map opens with cached pins, keeps searches live and follows Listings refresh', async ({ page, request, baseURL }) => {
  const uri = process.env.MONGODB_URI || 'mongodb://127.0.0.1:27017/immo';
  test.skip(!baseURL?.includes('localhost') || !/^mongodb:\/\/(127\.0\.0\.1|localhost)[:/]/.test(uri), 'local only');
  const db = await MongoClient.connect(uri);
  const homes = db.db('immo').collection('listings');
  const refresh = () => request.get('/api/listings/top?refresh=1');
  const { insertedId } = await homes.insertOne({
    title: randomUUID(), url: 'https://fixture.invalid/' + randomUUID(), score: 100,
    address: 'Schottengasse 1, 1010 Wien', bezirk: '1010', price_total: 360000,
    area_m2: 75, rooms: 3, processed_at: new Date(), image_url: '/vienna-small.webp',
  });
  const price = page.locator('[data-id="' + insertedId + '"]').getByTestId('price');
  try {
    expect((await refresh()).ok()).toBe(true);
    await page.clock.install();
    const calls: string[] = [];
    await page.route('**/api/listings/map?*', route => {
      calls.push(route.request().url());
      return route.abort();
    });
    await page.goto('/dashboard/map');
    await expect(price).toContainText('360,000');
    await homes.updateOne({ _id: insertedId }, { $set: { price_total: 390000 } });
    await page.reload();
    await expect(price).toContainText('360,000');
    expect(calls).toEqual([]);

    // Wait for the lazy map chunk before advancing past its load timeout.
    await expect(page.locator('.leaflet-container').first()).toBeVisible();
    await page.unroute('**/api/listings/map?*');
    // The page's clock jumps ahead, but the server's shared page still expires in real time.
    expect((await refresh()).ok()).toBe(true);
    // Price updates do not send insert events. A long-open map must catch up on its own.
    await page.clock.fastForward(6 * 60_000);
    await expect(price).toContainText('390,000');
    await page.clock.setSystemTime(new Date());

    await page.goto('/dashboard/map?district=1010');
    await expect(price).toContainText('390,000');
    expect((await refresh()).ok()).toBe(true);
    await page.goto('/dashboard/map');
    await expect(price).toContainText('390,000');
  } finally {
    await homes.deleteOne({ _id: insertedId });
    await db.close();
    await refresh();
  }
});
