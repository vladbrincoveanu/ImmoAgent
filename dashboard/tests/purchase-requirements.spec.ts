import { test, expect } from '@playwright/test';
import { MongoClient } from 'mongodb';
import { randomUUID } from 'node:crypto';

test('commission and HWB filters agree across pagination, the drawer and the map', async ({ request, baseURL, page }) => {
  test.skip(!baseURL?.includes('localhost'), 'isolated database only');
  const db = await MongoClient.connect('mongodb://127.0.0.1:27017/immo');
  const homes = db.db().collection('listings');
  const run = randomUUID();
  const now = Math.floor(Date.now() / 1000);
  const ad = (suffix: string, extra = {}) => ({
    run, url: 'https://fixture.invalid/' + run + '/' + suffix, title: run + ' ' + suffix,
    bezirk: '1010', price_total: 360000, area_m2: 80, rooms: 3, year_built: 2012, score: 90,
    processed_at: now, image_url: '/vienna-small.webp', address: 'Schottengasse 1', ...extra,
  });
  const criteria = 'district=1010&max_price=500000&min_rooms=3&min_area=70&min_year=2005';
  const query = criteria + '&commission_free=true&min_energy_class=B';
  try {
    const { insertedIds: ids } = await homes.insertMany([
      ad('Provisionsfrei', { source_enum: 'willhaben', hwb_class_verified: true, is_provisionsfrei: false, energy_class: 'B', score: 61 }),
      ad('excellent', { source_enum: 'immo_kurier', hwb_class_verified: true, maklerprovision_pct: 0, energy_class: 'A++', score: 62 }),
      ad('commission', { maklerprovision_pct: 3, energy_class: 'B' }),
      ad('unknown fee', { energy_class: 'A+' }),
      ad('unknown energy', { is_provisionsfrei: true, fgee_value: 0.6 }),
      ad('poor grade', { is_provisionsfrei: true, energy_class: 'C' }),
      ad('old', { is_provisionsfrei: true, energy_class: 'B', processed_at: now - 3600 }),
      ad('old', { maklerprovision_pct: 3, energy_class: 'D' }),
      ad('Nicht provisionsfrei', { energy_class: 'A' }),
      ad('legacy', { source_enum: 'willhaben', is_provisionsfrei: true, energy_class: 'A' }),
      ad('Provisionsfrei im Grünen', { description: 'Käufercourtage: 3 %', is_provisionsfrei: true, energy_class: 'B' }),
    ]);
    const results = async (filters: string, path = 'top') => {
      const response = await request.get('/api/listings/' + path + '?' + filters);
      expect(response.status()).toBe(200);
      return response.json();
    };
    const filtered = await results(query + '&limit=1');
    expect(filtered).toMatchObject({ inventoryTotal: 2, nextOffset: 1 });
    expect(filtered.listings[0]).toMatchObject({ _id: String(ids[1]), commission_free: true, hwb_grade: 'A++' });
    expect((await results(query + '&limit=1&offset=1')).listings[0]._id).toBe(String(ids[0]));
    expect((await results(criteria + '&commission_free=true')).inventoryTotal).toBe(5);
    expect((await results(criteria + '&min_energy_class=A%2B')).inventoryTotal).toBe(2);
    expect((await results(criteria + '&min_energy_class=A%2B%2B')).inventoryTotal).toBe(1);
    expect((await results(query, 'map')).listings.map((row: { _id: string }) => row._id)).toEqual([String(ids[1]), String(ids[0])]);

    expect(await (await request.get('/api/insights?' + query)).json()).toMatchObject({ total: 2 });
    expect(await (await request.get('/api/listings/' + ids[0])).json()).toMatchObject({
      commission_free: true, hwb_grade: 'B',
    });
    await page.goto('/dashboard?' + criteria);
    await page.getByRole('button', { name: 'Open filters' }).click();
    const drawer = page.getByRole('dialog');
    await drawer.getByRole('checkbox', { name: /Commission-free only/i }).check();
    await drawer.getByLabel('Energy class (HWB)').selectOption('B');
    await drawer.getByRole('button', { name: 'Apply filters' }).click();
    await expect(page).toHaveURL(/commission_free=true&min_energy_class=B/);
    const cards = page.locator('.listing-card');
    await expect(cards).toHaveCount(2);
    await expect(cards.first()).toContainText('HWB A++');
    await expect(cards.first()).toContainText('Provisionsfrei');
    await page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Map', exact: true }).click();
    await expect(page).toHaveURL(/commission_free=true&min_energy_class=B/);
    await page.getByTestId('filters-btn').click();
    const popover = page.getByTestId('filter-popover');
    await expect(popover.getByRole('checkbox', { name: /Commission-free only/i })).toBeChecked();
    await popover.getByLabel('Energy class (HWB)').selectOption('A+');
    await popover.getByTestId('filter-apply').click();
    await expect(page).toHaveURL(/min_energy_class=A%2B(&|$)/);
    await expect(page.getByTestId('slim-listing-card')).toHaveCount(1);
    await expect(page.getByTestId('slim-listing-card')).toContainText('excellent');

    await page.setViewportSize({ width: 375, height: 812 });
    await page.goto('/dashboard?' + query + '&min_score=85');
    await page.getByRole('button', { name: 'Show any energy class' }).click();
    await expect(page).toHaveURL(/commission_free=true/);
    await expect(page).not.toHaveURL(/min_energy_class/);
    await expect(cards).toHaveCount(3);
    await page.getByRole('button', { name: 'Open filters' }).click();
    await drawer.getByRole('button', { name: 'Reset' }).click();
    await expect(drawer.getByRole('checkbox', { name: /Commission-free only/i })).not.toBeChecked();
    await expect(drawer.getByLabel('Energy class (HWB)')).toHaveValue('');
  } finally {
    await homes.deleteMany({ run });
    await db.close();
  }
});
