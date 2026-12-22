import { expect, type APIRequestContext } from '@playwright/test';
import { randomBytes } from 'node:crypto';
import { test } from './mcp-fixture';
import { trialQuery } from '../lib/mcp/trial';
import { usageReport } from '../lib/mcp/usage';
import { purchases, seedListings } from './listings-fixture';

const path = '/api/mcp/demo';
const buyer = '/api/mcp/buyer';
const headers = { Accept: 'application/json, text/event-stream' };
const network = () => ({ 'x-vercel-forwarded-for': '2001:db8::' + randomBytes(2).toString('hex') + ':' + randomBytes(2).toString('hex') });

seedListings(() => [
  ...purchases(),
  ...[{ is_genossenschaft: true, buyable: false }, { listing_status: 'taken' }, { url_is_valid: false },
    { source_enum: 'derstandard' }].map((fields, i) => ({
    ...purchases()[0], title: 'Private fixture ' + i, price_total: 200000 + i, ...fields,
  })),
]);

function client(request: APIRequestContext, ip = network()) {
  return async (url: string, name?: string, args = {}, extra = {}) => {
    const response = await request.post(url, {
      headers: { ...headers, ...ip, ...extra },
      data: { jsonrpc: '2.0', id: 1, method: name ? 'tools/call' : 'tools/list',
        params: name ? { name, arguments: args } : {} },
    });
    expect(response.status()).toBe(200);
    expect(response.headers()['cache-control']).toContain('no-store');
    const raw = await response.text();
    return JSON.parse(raw.split('\n').find(line => line.startsWith('data:'))?.slice(5) ?? raw).result;
  };
}

test('the trial pages through live purchase listings and exposes the buyer data tools', async ({ request, mcp }) => {
  const rpc = client(request);
  const names = ['benchmark_apartment', 'compare_districts', 'compare_monthly_charges', 'district_history',
    'market_insights', 'price_cuts', 'screen_purchase', 'search_listings'];
  for (const url of [path, buyer]) {
    const { tools } = await rpc(url);
    expect(tools.map((tool: { name: string }) => tool.name).sort()).toEqual(names);
    expect((await request.post(url, { headers: { ...headers, origin: 'https://other.invalid' }, data: {} })).status()).toBe(403);
  }
  expect((await rpc(path, 'search_listings', { limit: 26 })).isError).toBe(true);
  const filters = { min_rooms: 3, sort: 'price_asc', limit: 4 };
  const first = (await rpc(path, 'search_listings', filters)).structuredContent;
  expect(first).toMatchObject({ matched_listings: 6, next_offset: 4, charge_eur: 0,
    trial: { remaining: 19, limit: 20 } });
  expect(first.listings[0]).toMatchObject({ district: '1020', asking_eur: 280000, area_m2: 70 });
  expect(first.listings).toEqual((await mcp.invoke('search_listings', filters)).structuredContent.listings);
  expect(JSON.stringify(first)).not.toMatch(/Private fixture|fixture.invalid|derstandard|monthly_rent_eur/i);
  const second = (await rpc(buyer, 'search_listings', { ...filters, offset: first.next_offset })).structuredContent;
  expect(second).toMatchObject({ next_offset: null, trial: { remaining: 18 } });
  expect(second.listings).toHaveLength(2);
  const details = (await rpc(path, 'search_listings', { listing_id: first.listings[0].listing_id })).structuredContent;
  expect(details.listings[0].asking_history).toBeDefined();
  expect((await request.post('/api/mcp', { headers, data: {} })).status()).toBe(401);
});

test('both free URLs share 20 data queries and require payment even under concurrent calls', async ({ request, mcp, page }) => {
  const ip = network();
  const rpc = client(request, ip);
  const query = { district: '1020', area_m2: 70, asking_price_eur: 300000 };
  const lookups = [
    ['compare_districts', { districts: ['1020'] }], ['price_cuts', {}], ['district_history', { district: '1020' }],
    ['market_insights', { district: '1020' }], ['benchmark_apartment', query],
  ] as const;
  for (let i = 0; i < 19; i++) {
    const [tool, args] = lookups[Math.min(i, lookups.length - 1)];
    const data = (await rpc(i % 2 ? buyer : path, tool, args)).structuredContent;
    expect(data.trial.remaining).toBe(19 - i);
  }
  // A concurrent request must not show the paywall for a query that can still fail.
  let blocked;
  const failed = await trialQuery(mcp.db, new Headers(ip), async () => {
    blocked = await rpc(path, 'search_listings');
    throw new Error('Interrupted read');
  });
  expect(blocked).toMatchObject({ isError: true, structuredContent: { error: 'query_in_progress' } });
  expect(failed.isError).toBe(true);
  await page.setExtraHTTPHeaders(ip);
  await page.goto('/mcp#connect');
  const guide = page.locator('#connect');
  await expect(guide).toContainText('1 free query left');
  const race = await Promise.all([path, buyer, path].map(url => rpc(url, 'search_listings')));
  expect(race.filter(row => !row.isError)).toHaveLength(1);
  expect(race.find(row => !row.isError).structuredContent.trial.remaining).toBe(0);
  for (const url of [path, buyer]) {
    const denied = await rpc(url, 'search_listings', {}, { Authorization: 'Bearer ' + mcp.key });
    expect(denied).toMatchObject({ isError: true, structuredContent: { error: 'payment_required',
      trial: { remaining: 0, upgrade_url: 'https://immo-wien.xyz/mcp#access' } } });
    expect(denied.structuredContent.listings).toBeUndefined();
    expect(denied.content[0].text).toContain('https://immo-wien.xyz/mcp#access');
  }
  await guide.getByRole('button', { name: 'Search for free' }).click();
  await expect(guide.getByRole('link', { name: /Continue with Pro/ })).toHaveAttribute('href', '#access');
  await page.reload();
  await expect(guide).toContainText('20 free queries used');
  await expect(guide.getByRole('button', { name: 'Search for free' })).toHaveCount(0);
  await guide.getByRole('link', { name: /Continue with Pro/ }).click();
  await expect(page.locator('#access')).toBeInViewport();
  expect((await client(request)(path, 'search_listings')).structuredContent.trial.remaining).toBe(19);
  const paid = (await mcp.invoke('search_listings')).structuredContent;
  expect(paid.listings).toHaveLength(6);
  expect(paid.trial).toBeUndefined();
});

test('counts requests, searches and refusals per assistant without saving the network', async ({ request, mcp }) => {
  const ip = network();
  const agent = { 'user-agent': 'openai-mcp/1.0.0' };
  const rpc = client(request, ip);
  const day = async () => (await usageReport(mcp.db, new Date().toISOString().slice(0, 10))).mcp.find(row => row.name === 'chatgpt')!;
  const before = await day();
  await rpc(path, undefined, {}, agent);
  for (let i = 0; i < 21; i++) await rpc(path, 'price_cuts', {}, agent);
  const after = await day();
  expect([after.requests - before.requests, after.searches - before.searches, after.refused - before.refused]).toEqual([22, 20, 1]);
  expect(JSON.stringify(await mcp.db.collection('usage_days').find().toArray())).not.toMatch(/2001:db8|openai/);
});

test('free setup and live search work on a phone without an account or key', async ({ page }) => {
  await page.setExtraHTTPHeaders(network());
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
  const price = guide.getByLabel('Max price');
  await price.fill('400000');
  await expect(guide.locator('blockquote')).toContainText('1020 for up to €400,000');
  const response = page.waitForResponse(r => r.url().endsWith(path));
  await submit.click();
  const res = await response;
  expect(res.ok()).toBe(true);
  expect(res.request().headers().authorization).toBeUndefined();
  expect(res.request().postDataJSON().params).toMatchObject({
    name: 'search_listings', arguments: { districts: ['1020'], max_price_eur: 400000 },
  });
  const table = guide.getByRole('table');
  await expect(table.getByRole('link').first()).toHaveAttribute('href', /^\/dashboard\/listings\//);
  await expect(table).toContainText('€280,000');
  await expect(table).toContainText('€380,000');
  await expect(guide).toContainText('19 free queries left');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await price.fill('200000');
  await expect(table).toHaveCount(0);
  await submit.click();
  await expect(guide).toContainText('No matches');
  await expect(guide).toContainText('18 free queries left');
  await page.reload();
  await expect(guide).toContainText('18 free queries left');
  await guide.getByLabel('District').selectOption('');
  await price.fill('');
  await submit.click();
  await expect(table).toContainText('1–5 of 6');
  await guide.getByRole('button', { name: /Next page/ }).click();
  await expect(table).toContainText('6 of 6');
  await expect(table).toContainText('€520,000');
  await expect(guide).toContainText('16 free queries left');
  await guide.getByRole('button', { name: 'Codex', exact: true }).click();
  await guide.getByRole('button', { name: 'Pro', exact: true }).click();
  await expect(guide.locator('pre')).toContainText('IMMO_WIEN_MCP_KEY');
  await expect(guide.locator('pre')).not.toContainText('/demo');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

test('both homepages link directly to the free trial and preserve the campaign', async ({ page }) => {
  for (const [home, link] of [['/', 'Try it with your assistant'], ['/de', 'Mit deinem Assistenten testen']]) {
    await page.goto(home + '?utm_source=trial');
    await expect(page.getByRole('link', { name: link })).toHaveAttribute('href', '/mcp?utm_source=trial#connect');
  }
});

test('a failed live search can be retried without showing invented matches', async ({ page }) => {
  await page.setExtraHTTPHeaders(network());
  await page.goto('/mcp#connect');
  const guide = page.locator('#connect');
  const submit = guide.getByRole('button', { name: 'Search for free' });
  for (const [status, message] of [[429, 'hourly request limit'], [503, 'couldn’t load listings']] as const) {
    await page.route(path, route => route.fulfill({ status }), { times: 1 });
    await submit.click();
    await expect(guide).toContainText(message);
    await expect(guide.getByRole('table')).toHaveCount(0);
  }
  await submit.click();
  await expect(guide.getByRole('table')).toContainText('€280,000');
});
