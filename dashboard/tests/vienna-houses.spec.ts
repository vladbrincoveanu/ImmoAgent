import { expect, test } from '@playwright/test';
import { MongoClient } from 'mongodb';
import { freeListings } from '../lib/site';
import { proTest } from './pro-fixture';

const prefix = 'https://fixture.invalid/house/';
const client = new MongoClient(process.env.MONGODB_URI || 'mongodb://localhost:27017/immo');
const houses = () => client.db('immo').collection<{ _id: string }>('vienna_houses');
const total = freeListings + 2;
const photo = 'https://fixture.invalid/house.jpg';

function house(name: string, extra = {}) {
  return { _id: prefix + name, url: prefix + name, source: 'wohnnet', title: 'Fixture ' + name, postcode: '1210',
    price_total: 700000, area_m2: 140, rooms: 5, processed_at: Date.now() / 1000, ...extra };
}

test.beforeAll(async ({ request }) => {
  await client.connect();
  await houses().insertMany([
    house('cheap', { postcode: '1220', price_total: 410000, area_m2: 96.5, rooms: 4, image_url: photo }),
    ...Array.from({ length: total - 1 }, (_, i) => house('more-' + i, { price_total: 700000 + i * 1000 })),
    house('withdrawn', { price_total: 1000000, processed_at: Date.now() / 1000 - 4 * 86400 }),
  ]);
  await request.get('/api/listings/top?refresh=1');
});

test.afterAll(async () => {
  await houses().deleteMany({ _id: { $regex: '^' + prefix } });
  await client.close();
});

test('the dashboard lists Vienna houses and opens their page, which filter by district', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
  await page.route(photo, route => route.fulfill({ contentType: 'image/svg+xml',
    body: '<svg xmlns="http://www.w3.org/2000/svg" width="640" height="400"/>' }));
  await page.setViewportSize({ width: 320, height: 700 });
  await page.goto('/dashboard');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Vienna apartments and houses');
  const types = page.getByRole('navigation', { name: 'Home type' });
  const section = page.getByRole('region', { name: 'Vienna houses' });
  await expect(section).toContainText(total + ' homes');
  await expect(section.locator('li')).toHaveCount(freeListings);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  const district = page.getByRole('combobox', { name: 'District', exact: true });
  await district.selectOption('1220');
  await expect(section.locator('li')).toHaveCount(1);
  await expect(section.locator('li img')).toHaveAttribute('src', photo);
  await district.selectOption('1010');
  await expect(section).toContainText('No home matches these filters.');
  // The full list must not repeat the filters that found nothing.
  await expect(section.getByRole('link')).toHaveAttribute('href', '/vienna-houses');
  await district.selectOption('');
  await expect(section.locator('li')).toHaveCount(freeListings);
  await section.getByRole('link', { name: 'Open the full list of Vienna houses' }).click();

  const rows = page.locator('main li');
  await expect(page).toHaveURL(/\/vienna-houses$/);
  await expect(types.getByRole('link', { name: 'Houses' })).toHaveAttribute('aria-current', 'page');
  await expect(page.getByRole('status')).toHaveText(total + ' houses');
  await expect(rows).toHaveCount(freeListings);
  await expect(page.getByTestId('pro-results')).toContainText(`Pro shows all ${total}`);
  for (const text of ['Donaustadt', '1220', '€410,000', '96.5 m² · 4 rooms', 'wohnnet']) await expect(rows.first()).toContainText(text);
  await expect(rows.first().getByRole('link')).toHaveAttribute('href', prefix + 'cheap');
  await expect(rows.nth(1)).toContainText('No photo');
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);

  await page.getByLabel('District').selectOption('1220');
  await page.getByRole('button', { name: 'Show houses' }).click();
  await expect(rows).toHaveCount(1);
  await expect(page.getByLabel('District')).toHaveValue('1220');
  expect(errors).toEqual([]);
});

proTest('Pro lists every Vienna house', async ({ page }) => {
  await page.goto('/vienna-houses');
  await expect(page.locator('main li')).toHaveCount(total);
});
