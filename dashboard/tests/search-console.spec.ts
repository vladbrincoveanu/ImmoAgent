import { expect, test } from '@playwright/test';
import { MongoClient, ObjectId } from 'mongodb';
import { hash, nonce } from '../lib/mcp/access';

const uri = process.env.MONGODB_URI || 'mongodb://localhost:27017/immo';
const endpoint = '/api/admin/search-console';
const path = '/de/genossenschaftswohnungen/1220-wien';

test('admin can explore the Google queries behind a landing page separately from conversions', async ({ context, page, baseURL }) => {
  test.skip(!baseURL?.includes('localhost') || !/^mongodb:\/\/(localhost|127\.0\.0\.1)[:/]/.test(uri));
  const client = await MongoClient.connect(uri);
  const accounts = client.db('immo').collection('web_accounts');
  const id = new ObjectId();
  const token = nonce();
  const marker = hash('form/' + token);
  const headers = { 'X-Immo-Profile': marker };
  const report = page.getByRole('region', { name: 'Google Search Console' });
  const conversions = page.getByRole('table', { name: 'Conversions by landing page' });
  try {
    expect((await page.request.get(endpoint)).status()).toBe(403);
    await accounts.insertOne({ _id: id, name: 'Local tester', email: id + '@example.org', admin: true,
      sessions: [{ digest: hash(token), expires: new Date(Date.now() + 120000) }] });
    await context.addCookies([{ name: 'immo_session', value: token, url: baseURL! }]);
    expect((await page.request.get(endpoint, { headers: { ...headers, origin: 'https://other.invalid' } })).status()).toBe(403);
    expect((await page.request.get(endpoint, { headers: { 'X-Immo-Profile': 'changed' } })).status()).toBe(403);
    const disconnected = await page.request.get(endpoint, { headers });
    expect(disconnected.headers()['cache-control']).toContain('no-store');
    expect(['connect', 'unconfigured']).toContain((await disconnected.json()).status);

    await page.route('**/api/admin/demand', async route => {
      const response = await route.fetch();
      const data = await response.json();
      data.conversions = [{ daysAgo: 3, channel: 'google', path, visits: 25, provider: 6, waitlist: 0, checkout: 2, paid: 1 }];
      await route.fulfill({ json: data });
    });
    let mode = 'connect';
    let params = new URLSearchParams();
    await page.route('**' + endpoint + '?*', async route => {
      expect(route.request().headers()['x-immo-profile']).toBe(marker);
      params = new URL(route.request().url()).searchParams;
      const rows = Array.from({ length: 11 }, (_, i) => ({
        query: i === 0 ? 'günstige wohnungen in wien' : 'flats in vienna ' + i,
        clicks: 4, impressions: 80, ctr: 0.05, position: 2.37,
      }));
      if (mode === 'failed') return route.fulfill({ status: 502 });
      if (mode === 'ready') return route.fulfill({ json: {
        status: 'ready', startDate: '2026-03-02', endDate: '2026-03-29', rows: params.get('lang') === 'EN' ? [] : rows,
      } });
      await route.fulfill({ json: { status: mode } });
    });
    await page.goto('/admin/demand', { waitUntil: 'domcontentloaded' });
    await expect(report.getByRole('button', { name: 'Connect Search Console' })).toBeVisible();
    await page.getByLabel('Landing language').selectOption('DE');
    await page.getByLabel('Visit period').selectOption({ label: 'Last 28 complete days' });
    await conversions.getByRole('button', { name: 'View Google queries' }).click();
    await expect(page.getByLabel('Traffic source')).toHaveValue('google');
    await expect(page.getByRole('combobox', { name: 'Landing page' })).toHaveValue(path);
    // Return from consent with the conversion filters the admin chose.
    await page.getByLabel('Traffic source').selectOption('all');
    const filters = await report.locator('input[name=filters]').inputValue();
    mode = 'ready';
    await page.goto('/admin/demand?' + filters + '&console=connected#google-queries', { waitUntil: 'domcontentloaded' });
    await expect(page.getByLabel('Traffic source')).toHaveValue('all');
    const table = report.getByRole('table', { name: 'Google search queries' });
    await expect(table.getByRole('row').nth(1).locator('th,td')).toHaveText(['günstige wohnungen in wien', '4', '80', '5.0%', '2.4']);
    expect(Object.fromEntries(params)).toEqual({ period: '3', lang: 'DE', page: path });
    await expect(table.getByText('Paid')).toHaveCount(0);
    await expect(conversions.getByText('Paid')).toBeVisible();
    await report.getByRole('button', { name: 'Next' }).click();
    await expect(table.getByText('flats in vienna 10')).toBeVisible();
    await report.getByLabel('Only searches with 8 or more words').check();
    await expect.poll(() => params.get('long')).toBe('1');
    await expect(table.getByText('günstige wohnungen in wien')).toBeVisible();
    await page.getByLabel('Landing language').selectOption('EN');
    await expect(report).toContainText('no visible queries');
    expect(params.get('page')).toBe('');
    await expect(table).toHaveCount(0);
    await page.getByLabel('Traffic source').selectOption('bing');
    await expect(report).toHaveCount(0);
    mode = 'failed';
    await page.getByLabel('Landing language').selectOption('DE');
    await page.getByLabel('Traffic source').selectOption('google');
    await expect(report).toContainText('unavailable');
    await expect(conversions.getByText(path, { exact: false })).toBeVisible();
    mode = 'expired';
    await report.getByRole('button', { name: 'Retry' }).click();
    await expect(report).toContainText('Google access expired');
    await accounts.updateOne({ _id: id }, { $unset: { admin: true } });
    expect((await page.request.get(endpoint, { headers })).status()).toBe(403);
  } finally {
    await accounts.deleteOne({ _id: id });
    await client.close();
  }
});
