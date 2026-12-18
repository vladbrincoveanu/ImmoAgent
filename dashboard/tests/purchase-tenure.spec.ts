import { test, expect } from '@playwright/test';
import { MongoClient } from 'mongodb';
import { randomUUID } from 'node:crypto';

test('purchase filters exclude indefinite tenancies and leased land independently before paging', async ({ request, baseURL, page }) => {
  const uri = process.env.MONGODB_URI || 'mongodb://127.0.0.1:27017/immo';
  test.skip(!baseURL?.includes('localhost') || !/^mongodb:\/\/(127\.0\.0\.1|localhost)[:/]/.test(uri), 'local fixtures only');
  const db = await MongoClient.connect(uri);
  const homes = db.db('immo').collection('listings');
  const run = randomUUID();
  const home = (title: string, extra = {}) => ({
    run, title: run + ' ' + title, url: 'https://fixture.invalid/' + randomUUID(),
    bezirk: '1010', address: 'Schottengasse 1', price_total: 290000, area_m2: 73, rooms: 3,
    year_built: 2011, score: 90, processed_at: new Date(), image_url: '/vienna-small.webp', ...extra,
  });
  const criteria = 'district=1010&min_year=2010';
  const tenants = 'include_indefinitely_rented=true';
  const land = 'include_leasehold=true';
  const results = async (path: string, query = '') => {
    const response = await request.get('/api/' + path + '?' + criteria + query);
    expect(response.status()).toBe(200);
    return response.json();
  };
  try {
    await homes.insertMany([
      home('Altbau', { processed_at: new Date(Date.now() - 60000) }),
      home('Altbau', { description: 'Die Wohnung ist unbefristet vermietet.' }),
      home('Baurechtswohnung'),
      home('Beides', { purchase_description: 'Unbefristeter Mietvertrag. Haus auf Pachtgrund.' }),
      home('Frei', { score: 50 }),
      home('Befristet vermietet', { score: 55, description: 'Eigengrund, kein Baurecht.' }),
    ]);
    const first = await results('listings/top', '&limit=1');
    expect(first).toMatchObject({ inventoryTotal: 2, nextOffset: 1 });
    expect(first.listings[0].title).toContain('Befristet vermietet');
    expect((await results('listings/top', '&limit=1&offset=1')).listings[0].title).toContain('Frei');
    for (const [query, count] of [['', 2], ['&' + tenants, 3], ['&' + land, 3], ['&' + tenants + '&' + land, 5]] as const) {
      expect((await results('listings/top', query)).inventoryTotal).toBe(count);
      expect((await results('listings/map', query)).listings).toHaveLength(count);
      expect((await results('insights', query)).total).toBe(count);
    }

    await page.goto('/dashboard?' + criteria);
    const drawer = page.getByRole('dialog');
    const rentCheck = { name: /Hide indefinitely rented homes/ };
    const landCheck = { name: /Hide homes on leased land/ };
    await page.getByRole('button', { name: 'Open filters' }).click();
    await expect(drawer.getByRole('checkbox', rentCheck)).toBeChecked();
    await expect(drawer.getByRole('checkbox', landCheck)).toBeChecked();
    await drawer.getByRole('checkbox', rentCheck).uncheck();
    await drawer.getByRole('button', { name: 'Apply filters' }).click();
    const cards = page.locator('.listing-card');
    await expect(cards).toHaveCount(3);
    await expect(cards.first()).toContainText('Altbau');

    await page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Map', exact: true }).click();
    await page.getByTestId('filters-btn').click();
    const map = page.getByTestId('filter-popover');
    await expect(map.getByRole('checkbox', rentCheck)).not.toBeChecked();
    await expect(map.getByRole('checkbox', landCheck)).toBeChecked();
    await map.getByRole('checkbox', rentCheck).check();
    await map.getByRole('checkbox', landCheck).uncheck();
    await map.getByTestId('filter-apply').click();
    const pins = page.getByTestId('slim-listing-card');
    await expect(pins).toHaveCount(3);
    await expect(pins.first()).toContainText('Baurechtswohnung');
    await page.setViewportSize({ width: 375, height: 812 });
    await page.goto('/dashboard?' + criteria + '&' + tenants + '&' + land);
    await expect(cards).toHaveCount(5);
    await page.getByRole('button', { name: 'Open filters' }).click();
    await drawer.getByRole('button', { name: 'Reset' }).click();
    await expect(drawer.getByRole('checkbox', rentCheck)).toBeChecked();
    await expect(drawer.getByRole('checkbox', landCheck)).toBeChecked();
    await drawer.getByRole('button', { name: 'Apply filters' }).click();
    await expect(page).toHaveURL(/\/dashboard$/);
  } finally {
    await homes.deleteMany({ run });
    await db.close();
  }
});

test('returning from the co-op map shows both purchase filters', async ({ page }) => {
  await page.goto('/dashboard/map?genossenschaft=true');
  await page.getByTestId('filters-btn').click();
  const map = page.getByTestId('filter-popover');
  await expect(map).toBeVisible();
  await expect(map.getByRole('checkbox', { name: /Hide homes|Hide indefinitely/ })).toHaveCount(0);
  await page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Listings', exact: true }).click();
  await page.getByRole('button', { name: 'Open filters' }).click();
  const drawer = page.getByRole('dialog');
  await expect(drawer.getByRole('checkbox', { name: /Hide homes on leased land/ })).toBeChecked();
  await expect(drawer.getByRole('checkbox', { name: /Hide indefinitely rented homes/ })).toBeChecked();
});
