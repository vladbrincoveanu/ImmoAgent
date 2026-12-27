import { test, expect } from '@playwright/test';
import { MongoClient } from 'mongodb';
import { randomUUID } from 'node:crypto';
import { proTest } from './pro-fixture';

proTest('purchase filters exclude indefinite tenancies and leased land independently before paging', async ({ request, baseURL, page }) => {
  const uri = process.env.MONGODB_URI || 'mongodb://127.0.0.1:27017/immo';
  test.skip(!baseURL?.includes('localhost') || !/^mongodb:\/\/(127\.0\.0\.1|localhost)[:/]/.test(uri), 'local fixtures only');
  const db = await MongoClient.connect(uri);
  const homes = db.db('immo').collection('listings');
  const run = randomUUID();
  // One time for every home, so equal scores always sort the same way.
  const now = new Date();
  const home = (title: string, extra = {}) => ({
    run, title: run + ' ' + title, url: 'https://fixture.invalid/' + randomUUID(),
    bezirk: '1010', address: 'Schottengasse ' + (['Altbau', 'Baurechtswohnung', 'Beides', 'Frei', 'Befristet vermietet'].indexOf(title) + 1), price_total: 290000, area_m2: 73, rooms: 3,
    year_built: 2011, score: 90, processed_at: now, image_url: '/vienna-small.webp', ...extra,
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
      home('Altbau', { available_from: 'unbefristet' }),
      home('Baurechtswohnung'),
      home('Beides', { purchase_description: 'Unbefristeter Mietvertrag. Haus auf Pachtgrund.' }),
      home('Frei', { score: 50 }),
      home('Befristet vermietet', { score: 55, description: 'Eigengrund, kein Baurecht.' }),
    ]);
    const first = await results('listings/top', '&limit=1');
    expect(first).toMatchObject({ inventoryTotal: 1, nextOffset: null });
    expect(first.listings[0].title).toContain('Frei');
    for (const [query, count] of [['', 1], ['&' + tenants, 3], ['&' + land, 2], ['&' + tenants + '&' + land, 5]] as const) {
      expect((await results('listings/top', query)).inventoryTotal).toBe(count);
      expect((await results('listings/map', query)).listings).toHaveLength(count);
      expect((await results('insights', query)).total).toBe(count);
    }

    await page.goto('/dashboard?' + criteria);
    const drawer = page.getByRole('dialog');
    const rentCheck = { name: /Hide rented homes/ };
    const landCheck = { name: /Hide homes on leased land/ };
    await page.getByRole('button', { name: 'Open filters' }).click();
    await expect(drawer.getByRole('checkbox', rentCheck)).toBeChecked();
    await expect(drawer.getByRole('checkbox', landCheck)).toBeChecked();
    await drawer.getByRole('checkbox', rentCheck).uncheck();
    await drawer.getByRole('button', { name: 'Apply filters' }).click();
    const cards = page.locator('.listing-card');
    await expect(cards).toHaveCount(3);
    await expect(cards.filter({ hasText: 'Altbau' })).toHaveCount(1);

    await page.getByRole('link', { name: 'Map', exact: true }).click();
    await page.getByTestId('filters-btn').click();
    const map = page.getByRole('dialog', { name: 'Filters' });
    await expect(map.getByRole('checkbox', rentCheck)).not.toBeChecked();
    await expect(map.getByRole('checkbox', landCheck)).toBeChecked();
    await map.getByRole('checkbox', rentCheck).check();
    await map.getByRole('checkbox', landCheck).uncheck();
    await map.getByRole('button', { name: 'Apply filters' }).click();
    const pins = page.getByTestId('slim-listing-card');
    await expect(pins).toHaveCount(2);
    await expect(pins.filter({ hasText: 'Baurechtswohnung' })).toHaveCount(1);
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
  const map = page.getByRole('dialog', { name: 'Filters' });
  await expect(map).toBeVisible();
  await expect(map.getByRole('checkbox', { name: /Hide homes|Hide indefinitely/ })).toHaveCount(0);
  await page.keyboard.press('Escape');
  await page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Listings', exact: true }).click();
  await page.getByRole('button', { name: 'Open filters' }).click();
  const drawer = page.getByRole('dialog');
  await expect(drawer.getByRole('checkbox', { name: /Hide homes on leased land/ })).toBeChecked();
  await expect(drawer.getByRole('checkbox', { name: /Hide rented homes/ })).toBeChecked();
});

test('all three exclusions are checked by default at the end of the apartment filters', async ({ page }) => {
  await page.goto('/dashboard');
  await page.getByRole('button', { name: 'Open filters' }).click();
  const apartment = page.getByRole('dialog').getByRole('group', { name: 'Home', exact: true });
  const boxes = apartment.getByRole('checkbox');
  const labels = await boxes.evaluateAll(inputs => inputs.map(input => input.closest('label')?.textContent ?? ''));
  expect(labels.slice(-3)).toEqual([
    expect.stringContaining('Hide rented homes'),
    expect.stringContaining('Hide homes on leased land'),
    expect.stringContaining('Hide homes without a listed price'),
  ]);
  for (const box of (await boxes.all()).slice(-3)) await expect(box).toBeChecked();
});

test('only explicit price-on-request homes can be shown without a price on the list and map', async ({ request, baseURL, page }) => {
  const uri = process.env.MONGODB_URI || 'mongodb://127.0.0.1:27017/immo';
  test.skip(!baseURL?.includes('localhost') || !/^mongodb:\/\/(127\.0\.0\.1|localhost)[:/]/.test(uri), 'local fixtures only');
  const db = await MongoClient.connect(uri);
  const homes = db.db('immo').collection('listings');
  const run = randomUUID();
  const ad = (title: string, extra = {}) => ({
    run, title, url: 'https://fixture.invalid/' + randomUUID(), price_total: null, area_m2: 244, rooms: 6,
    bezirk: '1010', address: 'Schottengasse 1', source_enum: 'willhaben', processed_at: new Date(), image_url: '/vienna-small.webp', ...extra,
  });
  const criteria = 'district=1010&min_area=240';
  const show = '&include_price_on_request=true';
  try {
    await homes.insertMany([
      ad('Goldener Phönix', { unit_number: '6', price_total: 391828, processed_at: new Date(Date.now() - 60000) }),
      ad('Goldener Phönix', { unit_number: '6', price_on_request: true }), ad('Extraction failed'),
      ad('Outside price band', { price_total: 500 }), ad('Published price', { price_total: 900000, address: 'Graben 1' }),
      ad('Lower price', { price_total: 800000, price_on_request: false, address: 'Graben 2' }),
    ]);
    for (const feed of ['top', 'map']) {
      const results = async (query = '') => {
        const response = await request.get('/api/listings/' + feed + '?' + criteria + query);
        expect(response.status()).toBe(200);
        return (await response.json()).listings;
      };
      // Suppress percentages for a two-home sample. The older price must not reappear.
      const priced = [{ title: 'Lower price', price_vs_avg_pct: null }, { title: 'Published price', price_vs_avg_pct: null }];
      expect(await results('&sort=price_asc')).toMatchObject(priced);
      expect(await results('&sort=price_asc&sources=willhaben')).toMatchObject(priced);
      expect(await results(show + '&sort=price_asc')).toMatchObject([
        ...priced,
        { title: 'Goldener Phönix', price_total: null, price_is_estimated: false, price_vs_avg_pct: null },
      ]);
      expect(await results(show + '&max_price=850000')).toMatchObject([{ title: 'Lower price' }]);
      expect(await results(show + '&ltv=90&max_equity=250000&sort=price_asc')).toMatchObject(priced);
      // Bank mode keeps priced homes with no estimate. A fixed-loan cash cap includes fees.
      expect(await results(show + '&ltv=auto&max_equity=0&sort=price_asc')).toMatchObject(priced);
      expect(await results(show + '&ltv=90&max_equity=0&sort=price_asc')).toEqual([]);
    }

    await page.goto('/dashboard?' + criteria);
    await expect(page.locator('.listing-card')).toHaveCount(2);
    await page.getByRole('button', { name: 'Open filters' }).click();
    const drawer = page.getByRole('dialog');
    await drawer.getByRole('checkbox', { name: /Hide homes without a listed price/ }).uncheck();
    await drawer.getByRole('button', { name: 'Apply filters' }).click();
    const card = page.locator('.listing-card').filter({ hasText: 'Goldener Phönix' });
    await expect(card).toContainText('Price on request');
    await expect(card.getByTestId('listing-financing')).toHaveCount(0);
    await page.getByRole('link', { name: 'Map', exact: true }).click();
    await expect(page.getByTestId('slim-listing-card').filter({ hasText: 'Goldener Phönix' })).toContainText('Price on request');
    await expect(page.locator('.map-pin').filter({ hasText: 'Price on request' })).toHaveCount(1);
  } finally {
    await homes.deleteMany({ run });
    await db.close();
  }
});
