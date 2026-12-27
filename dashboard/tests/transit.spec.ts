import { test, expect, type Locator } from '@playwright/test';
import { MongoClient } from 'mongodb';
import { randomUUID } from 'node:crypto';

async function checkModes(scope: Locator) {
  for (const mode of ['bus', 'metro', 'tram']) {
    const stop = scope.getByTestId('transit-' + mode);
    await expect(stop).toBeVisible();
    await expect(stop).toContainText(/\d+ (km|m)/);
    expect(await stop.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
  }
}

test('show all three distances on cards, map and details and flag approximate or unavailable locations', async ({ page, baseURL }) => {
  test.skip(!baseURL?.includes('localhost'), 'isolated database only');
  const db = await MongoClient.connect(process.env.MONGODB_URI || 'mongodb://127.0.0.1:27017/immo');
  const homes = db.db('immo').collection('listings');
  const run = randomUUID();
  const home = (suffix: string, extra = {}) => ({
    run, url: 'https://fixture.invalid/' + run + '/' + suffix, title: run + ' ' + suffix,
    bezirk: '1010', price_total: 360000, area_m2: 80, rooms: 3, score: 88,
    processed_at: Math.floor(Date.now() / 1000), image_url: '/vienna-small.webp', ...extra,
  });
  const property = { address: 'Schottengasse 1, 1010 Wien' };
  const rental = { is_genossenschaft: true, buyable: false, price_total: 900 };
  try {
    const { insertedIds } = await homes.insertMany([
      home('exact', property), home('unknown', { rooms: 4 }),
      home('builder', { ...rental, address: 'Schottengasse' }),
      home('transfer', { ...rental, coop_kind: 'private_transfer', coop_source: 'willhaben',
        coordinate_source: 'publisher', coordinates: { lat: 48.21, lon: 16.37 } }),
    ]);
    // The default ranking shows its score breakdown instead of the transit panel.
    await page.goto('/dashboard?district=1010&profile=urban_professional');
    const card = page.locator('.listing-card').filter({ hasText: run + ' exact' });
    await checkModes(card);
    await expect(card.getByTestId('transit-metro')).toContainText('Schottentor');
    await expect(page.locator('.listing-card').filter({ hasText: run + ' unknown' }).getByTestId('transit-unavailable')).toBeVisible();
    await card.click();
    await expect(page.getByRole('dialog').getByTestId('transit-metro').filter({ hasText: 'U2' })).toBeVisible();
    const similar = page.getByTestId('comparables-section').locator('a').filter({ hasText: run + ' unknown' });
    await expect(similar.getByTestId('transit-unavailable')).toBeVisible();
    await page.goto('/dashboard/listings/' + insertedIds[0]);
    await checkModes(page.locator('main'));
    await expect(page.getByTestId('transit-distances')).toContainText('from entrance');
    await page.goto('/dashboard/map?district=1010');
    const mapCard = page.locator('[data-id="' + insertedIds[0] + '"]');
    await checkModes(mapCard);
    await mapCard.click();
    await checkModes(page.getByTestId('selected-card'));
    await page.setViewportSize({ width: 320, height: 812 });
    await checkModes(page.locator('.map-deck').locator('[data-id="' + insertedIds[0] + '"]'));
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
    for (const [path, origin] of [['/coop', 'street midpoint'], ['/coop/private', 'approximate pin']]) {
      await page.goto(path + '?q=' + run);
      const offer = page.locator('.coop-offer');
      await checkModes(offer);
      await expect(offer.getByTestId('transit-distances')).toContainText(origin);
    }
  } finally {
    await homes.deleteMany({ run });
    await db.close();
  }
});
