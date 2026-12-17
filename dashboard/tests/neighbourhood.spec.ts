import { test, expect } from '@playwright/test';
import { MongoClient } from 'mongodb';
import { randomUUID } from 'node:crypto';

test('area advice follows the buyer profile and keeps unclear locations honest', async ({ page, baseURL }) => {
  test.skip(!baseURL?.includes('localhost'), 'isolated fixtures only');
  const db = await MongoClient.connect('mongodb://127.0.0.1:27017/immo');
  const homes = db.db().collection('listings');
  const run = randomUUID();
  const home = (title: string, extra = {}) => ({
    run, url: 'https://fixture.invalid/' + run + '/' + title, title: run + ' ' + title,
    bezirk: '1010', price_total: 360000, area_m2: 80, rooms: 3, score: 88,
    processed_at: Math.floor(Date.now() / 1000), image_url: '/vienna-small.webp', ...extra,
  });
  const property = { address: 'Schottengasse 1, 1010 Wien' };
  const rent = { is_genossenschaft: true, buyable: false, price_total: 900 };
  try {
    const { insertedIds } = await homes.insertMany([
      home('exact', property), home('unknown', { rooms: 4 }),
      home('builder', { ...rent, address: 'Schottengasse' }),
      home('private', { ...rent, coop_kind: 'private_transfer', coop_source: 'willhaben',
        coordinate_source: 'publisher', coordinates: { lat: 48.21, lon: 16.37 } }),
    ]);
    await page.goto('/dashboard?district=1010&profile=growing_family');
    const card = page.getByRole('button', { name: run + ' exact' });
    await expect(card.getByTestId('area-summary')).toContainText(/school/i);
    await expect(page.getByRole('button', { name: run + ' unknown' }).getByTestId('area-summary')).toHaveCount(0);
    await card.click();
    const area = page.getByRole('region', { name: 'Neighborhood' });
    await expect(area.getByRole('button', { name: 'With kids' })).toHaveAttribute('aria-pressed', 'true');
    await expect(area).toContainText('Public primary school');
    await expect(area).toContainText('Playground');
    await area.getByRole('button', { name: 'Transit' }).click();
    await expect(area).toContainText('Schottentor');
    await expect(area).toContainText('Good transit access');
    await page.setViewportSize({ width: 320, height: 812 });
    await page.goto('/dashboard/listings/' + insertedIds[0]);
    await expect(area).toContainText('Pharmacy');
    await expect(area).toContainText('Park');
    await expect(area).toContainText('from entrance');
    await area.getByText('What counts as nearby?').click();
    await expect(area).toContainText('800 m for the U-Bahn');
    expect(await area.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
    await page.goto('/dashboard/listings/' + insertedIds[1]);
    await expect(area).toContainText('Ask for the nearest cross street');
    await expect(area.getByRole('button')).toHaveCount(0);
    for (const [path, basis] of [['/coop', 'street midpoint'], ['/coop/private', 'approximate pin']]) {
      await page.goto(path + '?q=' + run);
      await page.getByRole('button', { name: /Neighborhood/ }).click();
      await expect(area).toContainText(basis);
      await area.getByRole('button', { name: 'With kids' }).click();
      await expect(area).toContainText('Playground');
      expect(await area.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
    }
  } finally {
    await homes.deleteMany({ run });
    await db.close();
  }
});
