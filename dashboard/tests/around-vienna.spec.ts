import { expect, test } from '@playwright/test';
import { MongoClient } from 'mongodb';
import { freeListings } from '../lib/site';
import { proTest } from './pro-fixture';

const prefix = 'https://fixture.invalid/umland/';
const client = new MongoClient(process.env.MONGODB_URI || 'mongodb://localhost:27017/immo');
const homes = () => client.db('immo').collection<{ _id: string }>('umland_homes');
const total = freeListings + 3;

function home(name: string, extra = {}) {
  return { _id: prefix + name, url: prefix + name, kind: 'house', title: 'Fixture ' + name, postcode: '2340', town: 'Mödling',
    price_total: 500000, area_m2: 120, rooms: 5, station: 'Mödling', station_m: 1840, exact_pin: true,
    processed_at: Date.now() / 1000, ...extra };
}

test.beforeAll(async ({ request }) => {
  await client.connect();
  await homes().insertMany([
    home('near', { station_m: 420, price_total: 640000 }),
    home('town-only', { postcode: '2500', town: 'Baden', station: 'Baden', station_m: 300, exact_pin: false }),
    home('direct', { postcode: '2000', town: 'Stockerau', station: 'Stockerau', station_m: 5000, price_total: 690000 }),
    home('flat', { kind: 'apartment', title: 'Fixture flat', rooms: 3, area_m2: 75, price_total: 290000 }),
    ...Array.from({ length: total - 4 }, (_, i) => home('more-' + i, { station_m: 6000 + i, price_total: 700000 + i * 1000 })),
    home('withdrawn', { station_m: 10, processed_at: Date.now() / 1000 - 4 * 86400 }),
  ]);
  await request.get('/api/listings/top?refresh=1');
});

test.afterAll(async () => {
  await homes().deleteMany({ _id: { $regex: '^' + prefix } });
  await client.close();
});

test('homes around Vienna show the closest station and filter by distance', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
  await page.setViewportSize({ width: 320, height: 700 });
  await page.goto('/dashboard');
  const section = page.getByRole('region', { name: 'Homes around Vienna' });
  await expect(section).toContainText(total + ' homes');
  await expect(section.locator('li')).toHaveCount(freeListings);
  await section.getByRole('link', { name: 'Filter by train station' }).click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Houses and apartments around Vienna near a train station');

  const rows = page.locator('main li');
  await expect(page.getByRole('status')).toHaveText(total + ' homes');
  await expect(rows).toHaveCount(freeListings);
  await expect(page.getByTestId('pro-results')).toContainText(`Pro shows all ${total}`);
  for (const text of ['Mödling', '2340', 'House · 120 m² · 5 rooms', 'Salzburger Nachrichten', 'Closest train station', '€640,000', '400 m']) await expect(rows.first()).toContainText(text);
  // The ad gives no street, so its 300 m would be false precision.
  await expect(rows.nth(1)).toContainText('About 1 km');
  await expect(rows.first().getByRole('link')).toHaveAttribute('href', prefix + 'near');
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);

  await page.getByLabel('Train station within').selectOption('2');
  await page.getByLabel('Type').selectOption('apartment');
  await page.getByLabel('Max price (€)').fill('300000');
  await page.getByRole('button', { name: 'Show homes' }).click();
  await expect(rows).toHaveCount(1);
  await expect(rows).toContainText('Apartment · 75 m² · 3 rooms');
  await expect(rows).toContainText('1.8 km');
  await expect(page.getByTestId('pro-results')).toHaveCount(0);
  await expect(page.getByLabel('Max price (€)')).toHaveValue('300000');

  await page.goto('/around-vienna');
  await page.getByLabel('Train to Praterstern').selectOption('direct');
  await page.getByRole('button', { name: 'Show homes' }).click();
  await expect(rows).toHaveCount(1);
  await expect(rows).toContainText('Direct to Praterstern: S3, S4, REX3');
  await expect(page.getByLabel('Train to Praterstern')).toHaveValue('direct');

  await page.goto('/around-vienna?maxPrice=1000');
  await expect(page.getByText('No home matches all your filters.')).toBeVisible();
  expect(errors).toEqual([]);
});

test('the filters switch the dashboard between apartments and houses', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 700 });
  await page.goto('/dashboard?max_price=650000');
  const apartments = page.getByRole('checkbox', { name: 'Apartments' });
  const houses = page.getByRole('checkbox', { name: 'Houses' });
  const rows = page.locator('#around-vienna li');
  const filters = page.getByRole('button', { name: 'Open filters' });
  const apply = page.getByRole('button', { name: 'Apply filters' });
  await expect(rows).toHaveCount(3);
  await expect(apartments).toHaveCount(0);
  await filters.click();
  await expect(apartments).toBeChecked();
  await expect(houses).toBeChecked();

  await apartments.click();
  await expect(apartments).not.toBeChecked();
  await apply.click();
  await expect(page).toHaveURL(/type=house/);
  await expect(filters).toContainText('1');
  await expect(page.locator('#around-vienna').getByRole('status')).toHaveText('2 homes');
  // An empty section only repeats that nothing matches.
  await expect(page.locator('#vienna-houses')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Refresh' })).toHaveCount(0);
  await expect(rows).toHaveCount(2);
  await expect(page.getByRole('link', { name: 'Filter by train station' })).toHaveAttribute('href', '/around-vienna?type=house&maxPrice=650000');
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);

  // Unticking the last type switches to the other one.
  await filters.click();
  await houses.click();
  await expect(apartments).toBeChecked();
  await expect(houses).not.toBeChecked();
  await apply.click();
  await expect(page.locator('#vienna-houses')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Refresh' })).toBeVisible();
  await expect(rows).toHaveCount(1);
  await expect(rows).toContainText('Apartment · 75 m² · 3 rooms');

  await filters.click();
  await houses.click();
  await apply.click();
  await expect(page).not.toHaveURL(/type=/);
  await expect(rows).toHaveCount(3);
});

proTest('Pro lists every home around Vienna', async ({ page }) => {
  await page.goto('/around-vienna');
  await expect(page.locator('main li')).toHaveCount(total);
  await expect(page.getByTestId('pro-results')).toHaveCount(0);
});
