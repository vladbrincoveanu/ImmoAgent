import { test, expect } from '@playwright/test';
import { MongoClient } from 'mongodb';
import { randomUUID } from 'node:crypto';

test('Map opens with cached pins, catches up on its own and follows Listings refresh', async ({ page, request, baseURL }) => {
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
      // Once drawn, the map searches its visible area. Leave that search waiting until the unroute below:
      // failing it would replace the cached pins with an error.
      if (new URL(route.request().url()).searchParams.has('bounds')) return;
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
    const live = page.waitForRequest(call => /listings\/map\?.*refresh=1/.test(call.url()));
    await page.clock.fastForward(6 * 60_000);
    await live;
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

test('Map opens with an expired shared page while the current homes load', async ({ page, request, baseURL }) => {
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
    // Nobody opened the map for two hours.
    await page.clock.install({ time: Date.now() + 2 * 3600_000 });
    let release = () => {};
    const released = new Promise<void>(resolve => { release = resolve; });
    await page.route('**/api/listings/map?*', async route => {
      await released;
      await route.continue().catch(() => { /* The map replaced this search. */ });
    });
    await page.goto('/dashboard/map');
    await expect(price).toContainText('360,000');
    await expect(page.getByText('Loading homes in this area…')).toBeVisible();
    await homes.updateOne({ _id: insertedId }, { $set: { price_total: 390000 } });
    release();
    await expect(price).toContainText('390,000');
    await expect(page.getByText('Loading homes in this area…')).toBeHidden();
  } finally {
    await homes.deleteOne({ _id: insertedId });
    await db.close();
    await refresh();
  }
});

for (const [kind, query, extra] of [
  ['Filtered', 'district=1010&min_rooms=3', {}],
  // Nothing else asks for this area, so the shared copy cannot reach another spec.
  ['Co-op', 'genossenschaft=true&min_area=74', { is_genossenschaft: true, buyable: false, coop_source: 'bautraeger_direct' }],
] as const) {
  test(`${kind} maps use the current price on live updates`, async ({ request }) => {
    const db = await MongoClient.connect(process.env.MONGODB_URI || 'mongodb://127.0.0.1:27017/immo');
    const homes = db.db('immo').collection('listings');
    const clear = () => request.get('/api/listings/top?refresh=1');
    const { insertedId } = await homes.insertOne({
      title: randomUUID(), url: 'https://fixture.invalid/' + randomUUID(), score: 100, bezirk: '1010', price_total: 360000,
      area_m2: 75, rooms: 3, processed_at: new Date(), image_url: '/vienna-small.webp', ...extra,
    });
    const price = async (search: string) => {
      const { listings } = await (await request.get('/api/listings/map?' + search)).json();
      return listings.find((home: { _id: string }) => home._id === String(insertedId))?.price_total;
    };
    try {
      await clear();
      expect(await price(query)).toBe(360000);
      await homes.updateOne({ _id: insertedId }, { $set: { price_total: 390000 } });
      // A filtered purchase must not keep showing the old owner price.
      const current = kind === 'Filtered' ? 390000 : 360000;
      expect(await price(query)).toBe(current);
      // The order of the filters does not matter, and a linked home does not need its own copy.
      expect(await price(query.split('&').reverse().join('&') + '&focus=' + insertedId)).toBe(current);
      expect(await price(query + '&refresh=1')).toBe(390000);
      if (kind === 'Filtered') {
        await clear();
        expect(await price(query)).toBe(390000);
      }
    } finally {
      await homes.deleteOne({ _id: insertedId });
      await db.close();
      await clear();
    }
  });
}

test('a shared search still catches up with new homes', async ({ page }) => {
  await page.clock.install();
  const calls: URLSearchParams[] = [];
  await page.route('**/api/listings/map?*', route => {
    calls.push(new URL(route.request().url()).searchParams);
    return route.fulfill({ json: { listings: [] } });
  });
  const live = () => calls.filter(call => call.has('refresh')).length;
  await page.route('**/api/listings/stream', route => route.fulfill({ contentType: 'text/event-stream',
    body: 'data: {"type":"new_listing","data":{"_id":"1"}}\n\ndata: {"type":"unsupported"}\n\n' }));
  const announced = page.waitForResponse(call => call.url().endsWith('/api/listings/stream'));
  await page.goto('/dashboard/map?district=1010');
  await announced;
  // The next search may be a copy from before the new home.
  await page.getByLabel('Sort').selectOption('price_asc');
  await expect.poll(() => calls.at(-1)?.get('sort')).toBe('price_asc');
  expect(live()).toBe(0);
  // A tick is skipped while a search is still loading, so keep moving the clock.
  await expect.poll(async () => { await page.clock.fastForward(15_000); return live(); }).toBe(1);

  await page.getByLabel('Sort').selectOption('score_desc');
  await expect.poll(() => calls.at(-1)?.get('sort')).toBe('score_desc');
  await expect.poll(async () => { await page.clock.fastForward(6 * 60_000); return live(); }).toBe(2);
});

test.describe('before any script loads', () => {
  for (const [screen, width, list] of [['a phone', 390, 'compact-listings-strip'], ['a desktop', 1280, 'listing-rail']] as const) {
    test(`the map page already holds its homes on ${screen}`, async ({ page, request, baseURL }) => {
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
      const cards = page.locator('[data-id]');
      const errors: string[] = [];
      page.on('pageerror', error => errors.push(error.message));
      page.on('console', message => { if (/hydrat|did not match/i.test(message.text())) errors.push(message.text()); });
      try {
        expect((await refresh()).ok()).toBe(true);
        await page.setViewportSize({ width, height: 844 });
        await page.route('**/_next/static/chunks/**', route => route.abort());
        await page.goto('/dashboard/map');
        await expect(page.getByTestId(list)).toBeVisible();
        await expect(price).toContainText('360,000');
        await expect(page.getByTestId('filters-btn')).toBeDisabled();

        // The HTML is the same for every link and visitor. Homes that may be wrong for this one stay out.
        await page.goto('/dashboard/map?district=1020');
        await expect(page.getByText('Loading map...')).toBeVisible();
        await expect(cards).toHaveCount(0);
        for (const [key, value] of [
          ['immo-buyer-list', { saved: [], hidden: [String(insertedId)] }],
          ['dashboard-invalidated-at', Date.now() + 60_000],
        ] as const) {
          await page.evaluate(([key, value]) => { localStorage.clear(); localStorage.setItem(key, value); }, [key, JSON.stringify(value)]);
          await page.goto('/dashboard/map');
          await expect(page.getByText('Loading map...')).toBeVisible();
          await expect(cards).toHaveCount(0);
        }

        // Once the scripts run, the same list works.
        await page.evaluate(() => localStorage.clear());
        await page.unroute('**/_next/static/chunks/**');
        await page.goto('/dashboard/map');
        await expect(page.getByTestId('filters-btn')).toBeEnabled();
        await price.click();
        await expect(page.locator('[data-id="' + insertedId + '"]')).toHaveAttribute('aria-pressed', 'true');
        expect(errors).toEqual([]);
      } finally {
        await homes.deleteOne({ _id: insertedId });
        await db.close();
        await refresh();
      }
    });
  }
});
