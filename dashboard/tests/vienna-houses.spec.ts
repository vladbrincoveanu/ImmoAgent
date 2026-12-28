import { expect, test } from '@playwright/test';
import { MongoClient } from 'mongodb';
import { freeListings } from '../lib/site';
import { purchases, seedListings } from './listings-fixture';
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
    house('let', { postcode: '1140', purchase_description: 'Superädifikat, vermietet bis 30.06.2028.' }),
    house('blank', { postcode: '1140' }),
    house('withdrawn', { price_total: 1000000, processed_at: Date.now() / 1000 - 4 * 86400 }),
  ]);
  await request.get('/api/listings/top?refresh=1');
});

test.afterAll(async () => {
  await houses().deleteMany({ _id: { $regex: '^' + prefix } });
  await client.close();
});

seedListings(purchases);

test('a house on leased land with a tenant needs both opt-ins and keeps both warnings', async ({ page }) => {
  const search = '/dashboard?type=house&district=1140&include_leasehold=true';
  await page.goto(search);
  await expect(page.getByTestId('dashboard-empty')).toBeVisible();
  await page.goto(search + '&include_indefinitely_rented=true');
  await expect(page.getByRole('article')).toContainText('Leased land · Let until 30.06.2028');
  await page.goto('/vienna-houses?include_leasehold=true&include_indefinitely_rented=true');
  await page.getByLabel('District').selectOption('1140');
  await page.getByRole('button', { name: 'Show houses' }).click();
  await expect(page).toHaveURL(/district=1140/);
  await expect(page.locator('main li')).toContainText('Leased land · Let until 30.06.2028');
  await page.goto('/dashboard?type=house&district=1140');
  await expect(page.getByTestId('dashboard-empty')).toBeVisible();
});

test('the dashboard shows Vienna houses among the apartments and follows the filters', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
  await page.route(photo, route => route.fulfill({ contentType: 'image/svg+xml',
    body: '<svg xmlns="http://www.w3.org/2000/svg" width="640" height="400"/>' }));
  await page.setViewportSize({ width: 320, height: 700 });
  await page.goto('/dashboard');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Vienna apartments and houses');
  const cards = page.getByRole('article');
  const status = page.locator('.search-title').getByRole('status');
  const flats = 6;
  // One house after every two apartments, then the rest. A free search shows some of them.
  await expect(cards).toHaveCount(freeListings);
  await expect(status).toHaveText(`Top ${freeListings} of ${flats + total}`);
  await expect(page.getByTestId('pro-results')).toContainText(`the top ${freeListings} homes`);
  await expect(cards.nth(0)).toContainText('Fixture flat');
  await expect(cards.nth(1)).toContainText('Fixture flat');
  await expect(cards.nth(2)).toContainText('Fixture cheap');
  await expect(cards.nth(2)).toContainText('House · 96.5 m² · 4 rooms');
  await expect(cards.nth(2).getByRole('link')).toHaveAttribute('href', prefix + 'cheap');
  await expect(cards.nth(2).locator('img')).toHaveAttribute('src', photo);
  await expect(cards.nth(3)).toContainText('Fixture flat');
  await expect(cards.nth(5)).toContainText('House · 140 m²');
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);

  await page.goto('/dashboard?sort=price_asc&max_price=450000');
  await expect(cards.locator('h2')).toHaveText(
    ['Fixture flat 4', 'Fixture flat 1', 'Fixture flat 5', 'Fixture flat 2', 'Fixture cheap', 'Fixture flat 6']);
  await page.goto('/dashboard?sort=price_desc&max_price=450000');
  await expect(cards.nth(1)).toContainText('Fixture cheap');
  await expect(cards.nth(0)).toContainText('Fixture flat 6');

  // €410,000 needs €88,218.60 in cash at the default loan share and fees.
  await page.goto('/dashboard?max_equity=88218.60');
  await expect(cards.filter({ hasText: 'House ·' })).toHaveCount(1);
  await page.goto('/dashboard?max_equity=88218.59');
  await expect(status).toHaveText('4 listings');
  await expect(cards.filter({ hasText: 'House ·' })).toHaveCount(0);

  // A district with one house and no apartment still counts as a result.
  await page.goto('/dashboard?district=1220');
  await expect(status).toHaveText('1 listing');
  await expect(cards).toHaveCount(1);
  await expect(page.getByTestId('dashboard-empty')).toHaveCount(0);

  await page.goto('/dashboard?type=apartment');
  await expect(status).toHaveText(flats + ' listings');
  await page.goto('/dashboard?type=house');
  await expect(status).toHaveText(`Top ${freeListings} of ${total}`);
  await expect(cards).toHaveCount(freeListings);
  // House ads don't name a year, so the filter can't confirm any of them.
  await page.goto('/dashboard?type=house&min_year=2000');
  await expect(page.getByTestId('dashboard-empty')).toContainText('Houses have no score, year built');
  await page.goto('/dashboard?min_score=1');
  await expect(cards.first()).toBeVisible();
  await expect(cards.filter({ hasText: 'House ·' })).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('the page contains the houses before any script runs, and a failed update says so', async ({ page, request }) => {
  const html = await (await request.get('/dashboard')).text();
  expect(html).toContain('Fixture cheap');
  await page.route('**/api/vienna-houses?*', route => route.fulfill({ status: 503, json: {} }));
  await page.goto('/dashboard?district=1010');
  await expect(page.locator('.listing-card')).toHaveCount(3);
  await expect(page.getByText('Couldn’t load the houses.')).toBeVisible();
});

test('the houses page lists them and filters by district', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
  await page.route(photo, route => route.fulfill({ contentType: 'image/svg+xml',
    body: '<svg xmlns="http://www.w3.org/2000/svg" width="640" height="400"/>' }));
  await page.setViewportSize({ width: 320, height: 700 });
  await page.goto('/around-vienna');
  await page.getByRole('link', { name: 'See houses in Vienna' }).click();
  const types = page.getByRole('navigation', { name: 'Home type' });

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

  await page.goto('/dashboard');
  await expect(page.getByRole('article').filter({ hasText: 'House ·' })).toHaveCount(total);
  await expect(page.locator('.search-title').getByRole('status')).toHaveText(6 + total + ' listings');
  await expect(page.getByTestId('pro-results')).toHaveCount(0);
});

test('a made-up session does not reveal more houses', async ({ request }) => {
  const response = await request.get('/api/vienna-houses?all=1', { headers: { Cookie: 'immo_alerts=made-up; immo_session=made-up' } });
  expect(response.headers()['cache-control']).toContain('no-store');
  const { total: found, homes } = await response.json();
  expect(found).toBe(total);
  expect(homes).toHaveLength(freeListings);
});
