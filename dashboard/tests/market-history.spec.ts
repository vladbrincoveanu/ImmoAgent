import { test, expect } from '@playwright/test';
import { MongoClient } from 'mongodb';
import { createHash, randomBytes } from 'node:crypto';
import { monthOffset } from '../lib/market-history';

const pageUrl = '/dashboard/taken?district=1010';
const endpoint = '/api/stats/market';
const historyRoutes = [endpoint, '/api/stats/taken', '/api/stats/taken-listings', '/api/stats/timeline',
  '/api/listings/507f1f77bcf86cd799439011/taken-detail'];

test('a guest or forged device receives no market or historical data', async ({ context, page, baseURL }) => {
  await context.addCookies([{ name: 'immo_alerts', value: 'forged', url: baseURL! }]);
  await page.goto(pageUrl);
  await expect(page.getByRole('link', { name: 'Get ImmoScouter Pro' })).toHaveAttribute('href', '/mcp#access');
  await expect(page.getByRole('heading', { name: 'Monthly trends' })).toHaveCount(0);
  for (const path of historyRoutes) {
    const response = await page.request.get(path + '?reservation=forged');
    expect(response.status()).toBe(402);
    expect(response.headers()['cache-control']).toContain('no-store');
    expect(Object.keys(await response.json())).toEqual(['error']);
  }
});

test('a paid buyer can compare months, sold and offline ads, districts and agencies until expiry', async ({ page }) => {
  const uri = process.env.MONGODB_URI || 'mongodb://localhost:27017/immo';
  test.skip(!/^mongodb:\/\/(localhost|127\.0\.0\.1)[:/]/.test(uri), 'uses local test seats');
  const client = await MongoClient.connect(uri);
  const seats = client.db('immo').collection('mcp_seats');
  const listings = client.db('immo').collection('listings');
  const reservation = randomBytes(32).toString('base64url');
  const key = 'immo_owner_' + randomBytes(32).toString('base64url');
  const current = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Vienna', year: 'numeric', month: '2-digit' }).format();
  const ad = { reservation, title: 'Market fixture', bezirk: '1010', area_m2: 60, price_total: 270000,
    price_at_scrape: 300000, processed_at: Date.now() - 1000, source_enum: 'immo_sn', agency_name: 'Sample agency' };
  const removals = [1, 2, 3].flatMap(delta => Array.from({ length: 5 }, (_, i) => ({
    ...ad, title: 'Historic apartment ' + i, price_at_scrape: 300000 + 6000 * delta, listing_status: 'taken',
    offline_reason: i === 0 ? 'sold' : 'removed', first_scraped_at: new Date(monthOffset(current, -delta) + '-01T12:00Z'),
    taken_at: new Date(monthOffset(current, -delta) + '-1' + delta + 'T12:00Z'), url_is_valid: false,
  })));
  try {
    await seats.insertOne({ reservation, state: 'active', paid_until: new Date(Date.now() + 180000),
      owner_hash: createHash('sha256').update(key).digest('hex') });
    const fixtures = [...removals, ad, { ...ad, purchase_reserved: true }, { ...ad, is_genossenschaft: true },
      { ...ad, area_m2: 0 }, { ...ad, area_m2: 'bad' }, { ...ad, title: 'Bieterverfahren' }, { ...ad, bezirk: '1230' }];
    await listings.insertMany(fixtures.map((v, i) => ({ ...v, url: 'https://fixture.invalid/' + reservation + '/' + i })));
    await page.goto(pageUrl);
    await page.getByLabel('Management key').fill(key);
    await page.getByRole('button', { name: 'Open market dashboard' }).click();
    await expect(page.getByRole('heading', { name: 'Monthly trends' })).toBeVisible();
    const response = await page.request.get(endpoint + '?district=1&size=medium');
    expect(response.status()).toBe(200);
    expect(response.headers()['cache-control']).toBe('private, no-store');
    const data = await response.json();
    const company = data.agencies.find((a: { label: string }) => a.label === ad.agency_name);
    expect(company.months[monthOffset(current, -1)]).toMatchObject({ added: 5, offline: 5, sold: 1, soldDays: 10, days: 10 });
    expect(data).toMatchObject({ tracked: 17, active: 1, checked: 0 });
    for (const query of ['?district=8888', '?size=constructor']) {
      expect((await page.request.get(endpoint + query)).status()).toBe(400);
    }
    expect((await page.request.get(endpoint, { headers: { Origin: 'https://example.org' } })).status()).toBe(403);
    await expect(page.getByRole('rowheader', { name: 'Salzburger Nachrichten' })).toBeVisible();
    await page.getByRole('button', { name: 'Agencies' }).click();
    const agency = page.getByRole('row').filter({ hasText: 'Sample agency' });
    await expect(agency).toContainText('-1 d');
    await page.locator('summary').filter({ hasText: 'Historic apartment' }).first().click();
    await expect(page.locator('details[open]')).toContainText('First seen');
    await expect(page.locator('details[open]')).toContainText('€306,000');
    await page.getByRole('button', { name: /Lowest opening price/ }).click();
    await expect(page.getByLabel('Chart measure')).toHaveValue('ask');
    await page.getByLabel('Review month').selectOption('24');
    await expect(page.getByText('Month in progress.', { exact: false })).toBeVisible();
    await expect(page.getByRole('columnheader', { name: 'Time online change' })).toHaveCount(0);
    await page.getByLabel('Review month').selectOption('23');
    await page.getByLabel('Chart measure').selectOption('soldDays');
    await page.getByRole('group', { name: 'Select a month' }).getByRole('button').nth(10).click();
    await expect(page.getByLabel('Review month')).toHaveValue('22');
    await page.locator('#market-trends svg g').filter({ hasText: /^23$/ }).locator('path').click();
    await expect(page.getByRole('combobox', { name: 'District' })).toHaveValue('1230');
    await expect(page.getByRole('heading', { name: /Median time online.*12 full months/ })).toBeVisible();
    const listingsLink = page.getByRole('link', { name: /View listings in/ });
    await expect(listingsLink).toHaveAttribute('href', '/dashboard?district=1230');
    const district = page.getByRole('combobox', { name: 'District' });
    // The browser's option values are mutable. Only a known district may reach the link.
    await district.locator('option[value="1020"]').evaluate(option => option.setAttribute('value', '1020&other=1'));
    await district.selectOption('1020&other=1');
    await expect(listingsLink).toHaveAttribute('href', '/dashboard');
    await district.selectOption('1230');
    await expect(listingsLink).toHaveAttribute('href', '/dashboard?district=1230');
    await page.setViewportSize({ width: 320, height: 660 });
    await page.getByLabel('Floor area').selectOption('small');
    await expect(page.getByRole('heading', { name: 'No purchase ads for this selection' })).toBeVisible();
    await page.route('**/api/stats/market?*', route => route.fulfill({ status: 503, json: {} }), { times: 1 });
    await page.getByRole('button', { name: 'Check all Vienna listings' }).click();
    await page.getByRole('button', { name: 'Try again' }).click();
    await expect(page.getByRole('heading', { name: 'Monthly trends' })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
    await seats.updateOne({ reservation }, { $set: { paid_until: new Date(0) } });
    await page.getByLabel('Floor area').selectOption('large');
    await expect(page.getByLabel('Management key')).toBeVisible();
    for (const path of historyRoutes) expect((await page.request.get(path)).status()).toBe(402);
  } finally {
    await listings.deleteMany({ reservation });
    await seats.deleteOne({ reservation });
    await client.close();
  }
});
