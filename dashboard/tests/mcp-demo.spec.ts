import { expect } from '@playwright/test';
import { ObjectId } from 'mongodb';
import { test } from './mcp-fixture';
import { seedListings } from './listings-fixture';

const path = '/api/mcp/demo';
const headers = { Accept: 'application/json, text/event-stream' };

const first = new ObjectId();
seedListings(() => [
  { _id: first, price_total: 612.55, own_funds: 0 },
  { price_total: 700, own_funds: null },
  { price_total: 780, own_funds: 8200.50 },
  { price_total: 910, own_funds: 10000 },
  { price_total: 520, listing_status: 'taken' },
  { price_total: 530, source_enum: 'derstandard' },
  { price_total: 540, url_is_valid: false },
  { price_total: 15000, coop_kind: 'private_transfer', monthly_rent_eur: 720 },
].map((fields, i) => ({
  title: 'Private fixture title', url: 'https://fixture.invalid/mcp-demo/' + first + '/' + i,
  is_genossenschaft: true, buyable: false, bezirk: '1020', area_m2: 75, rooms: 12,
  processed_at: new Date(), ...fields,
})));

test('keyless MCP previews live public co-ops and keeps Pro paging and tools separate', async ({ request, mcp }) => {
  const post = async (method: string, params = {}, key?: string) => {
    const response = await request.post(path, {
      headers: { ...headers, ...(key && { Authorization: 'Bearer ' + key }) },
      data: { jsonrpc: '2.0', id: 1, method, params },
    });
    expect(response.status()).toBe(200);
    expect(response.headers()['cache-control']).toContain('no-store');
    const raw = await response.text();
    return JSON.parse(raw.split('\n').find(line => line.startsWith('data:'))?.slice(5) ?? raw);
  };
  const init = await post('initialize', { protocolVersion: '2025-11-25', capabilities: {},
    clientInfo: { name: 'sample-check', version: '1' } });
  expect(init.result.serverInfo.name).toBe('immo-wien-demo');
  const { tools } = (await post('tools/list')).result;
  expect(tools).toMatchObject([{ name: 'search_coops', annotations: { readOnlyHint: true } }]);
  const filters = { districts: ['1020'], min_rooms: 12, max_monthly_rent_eur: 950 };
  const search = { name: 'search_coops', arguments: filters };
  const result = (await post('tools/call', search)).result.structuredContent;
  expect(result).toMatchObject({ matched_listings: 4, next_offset: null, charge_eur: 0, listings: [
    { listing: 'https://immo-wien.xyz/dashboard/listings/' + first, monthly_rent_eur: 612.55, contribution_eur: 0 },
    { monthly_rent_eur: 700, contribution_eur: null }, { monthly_rent_eur: 780, contribution_eur: 8200.50 },
  ] });
  expect(JSON.stringify(result)).not.toMatch(/fictional|Private fixture title|fixture.invalid/i);
  expect((await post('tools/call', search, mcp.key)).result.structuredContent).toEqual(result);
  const filtered = async (args: object) => (await post('tools/call', { ...search, arguments: { ...filters, ...args } })).result;
  expect((await filtered({ max_contribution_eur: 0 })).structuredContent.listings).toMatchObject([{ contribution_eur: 0 }]);
  expect((await filtered({ source: 'private_transfer' })).structuredContent.listings).toMatchObject([{ monthly_rent_eur: 720 }]);
  expect((await filtered({ max_monthly_rent_eur: 500 })).structuredContent.listings).toEqual([]);
  for (const args of [{ limit: 25 }, { offset: 3 }, { includeDerStandard: true }]) {
    expect((await filtered(args)).isError).toBe(true);
  }
  expect((await mcp.invoke('search_coops', { ...filters, offset: 3 })).structuredContent.listings)
    .toMatchObject([{ monthly_rent_eur: 910 }]);
  for (const name of ['send_feedback', 'market_insights', 'search_listings']) {
    const denied = await post('tools/call', { name, arguments: {} }, mcp.key);
    expect(denied.error || denied.result?.isError).toBeTruthy();
  }
  expect((await request.post('/api/mcp', { headers, data: {} })).status()).toBe(401);
  expect((await request.post(path, { headers: { ...headers, origin: 'https://other.invalid' }, data: {} })).status()).toBe(403);
});

test('free setup and live search work on a phone without an account or key', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await page.goto('/mcp#connect');
  const guide = page.locator('#connect');
  await expect(guide.getByRole('heading', { name: 'Connect your assistant' })).toBeInViewport();
  const submit = guide.getByRole('button', { name: 'Search for free' });
  await expect(submit).toBeInViewport();
  await expect(guide.getByRole('button', { name: 'Free', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await expect(guide.locator('pre')).toHaveText('https://immo-wien.xyz/api/mcp/demo');
  await page.context().grantPermissions(['clipboard-write', 'clipboard-read']);
  await guide.getByRole('button', { name: 'Copy URL' }).click();
  await expect(guide.getByText('Copied', { exact: true })).toBeVisible();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe('https://immo-wien.xyz/api/mcp/demo');
  for (const width of [320, 821, 375]) {
    await page.setViewportSize({ width, height: 812 });
    const clients = guide.getByRole('group', { name: 'MCP client' });
    expect(await clients.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  }
  for (const label of ['Claude Code', 'VS Code', 'Codex']) {
    await guide.getByRole('button', { name: label, exact: true }).click();
    const snippet = await guide.locator('pre').innerText();
    expect(snippet).toContain('https://immo-wien.xyz/api/mcp/demo');
    expect(snippet).not.toContain('Authorization');
    if (label === 'Codex') expect(snippet).toContain('[mcp_servers.');
    else expect(JSON.parse(snippet)[label === 'VS Code' ? 'servers' : 'mcpServers']).toBeTruthy();
    await expect(guide.locator('pre')).toBeVisible();
  }
  await guide.getByLabel('District').selectOption('1020');
  const rent = guide.getByLabel('Max rent');
  await rent.fill('800');
  await expect(guide.locator('blockquote')).toContainText('1020 for up to €800 a month');
  const response = page.waitForResponse(r => r.url().endsWith(path));
  await submit.click();
  const res = await response;
  expect(res.ok()).toBe(true);
  expect(res.request().headers().authorization).toBeUndefined();
  expect(res.request().postDataJSON().params).toMatchObject({
    name: 'search_coops', arguments: { districts: ['1020'], max_monthly_rent_eur: 800 },
  });
  const table = guide.getByRole('table');
  await expect(table.getByRole('link').first()).toHaveAttribute('href', '/dashboard/listings/' + first);
  await expect(table).toContainText('€612.55');
  await expect(table).toContainText('€0');
  await expect(table).toContainText('Unknown');
  await expect(table).toContainText('€8,200.50');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await guide.getByLabel('Listing source').selectOption('private_transfer');
  await expect(table).toHaveCount(0);
  await expect(guide.locator('blockquote')).toContainText('private co-op transfers in 1020');
  await submit.click();
  await expect(table).toContainText('€720');
  await expect(table.getByRole('link')).toHaveCount(1);
  await rent.fill('500');
  await expect(table).toHaveCount(0);
  await submit.click();
  await expect(guide).toContainText('No matches');
  await guide.getByRole('button', { name: 'Pro', exact: true }).click();
  await expect(guide.locator('pre')).toContainText('IMMO_WIEN_MCP_KEY');
  await expect(guide.locator('pre')).not.toContainText('/demo');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

test('both homepages link directly to the free trial and preserve the campaign', async ({ page }) => {
  for (const [home, link] of [['/', 'Try MCP for free'], ['/de', 'MCP kostenlos testen']]) {
    await page.goto(home + '?utm_source=trial');
    await expect(page.getByRole('link', { name: link })).toHaveAttribute('href', '/mcp?utm_source=trial#connect');
  }
});

test('a failed live search can be retried without showing invented matches', async ({ page }) => {
  await page.goto('/mcp#connect');
  const guide = page.locator('#connect');
  const submit = guide.getByRole('button', { name: 'Search for free' });
  for (const [status, message] of [[429, 'hourly limit'], [503, 'couldn’t load listings']] as const) {
    await page.route(path, route => route.fulfill({ status }), { times: 1 });
    await submit.click();
    await expect(guide).toContainText(message);
    await expect(guide.getByRole('table')).toHaveCount(0);
  }
  await submit.click();
  await expect(guide.getByRole('table')).toContainText('3 of 4 matches');
});
