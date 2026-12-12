import { test, expect } from '@playwright/test';
import { MongoClient } from 'mongodb';
import { createHash, randomBytes } from 'node:crypto';

const hash = (s: string) => createHash('sha256').update(s).digest('hex');
const unique = () => randomBytes(12).toString('hex');

test('pricing and contact are discoverable from free search, with public canonical pages', async ({ page, request }) => {
  await page.goto('/?utm_source=launch');
  await expect(page.getByRole('search')).toBeVisible();
  await expect(page.getByRole('link', { name: 'MCP & pricing' })).toHaveAttribute('href', '/mcp');
  await expect(page.locator('a[href^="mailto:contact@vladbrincoveanu.xyz"]')).toBeVisible();
  await page.getByRole('link', { name: 'Explore the MCP beta' }).click();
  await expect(page).toHaveURL(/mcp\?utm_source=launch/);
  await expect(page.getByRole('heading', { level: 1 })).toContainText('Vienna property data');
  await expect(page.locator('.beta-rate')).toContainText('€19');
  await expect(page.locator('.beta-rate')).toContainText('50');
  await expect(page.locator('link[rel=canonical]')).toHaveAttribute('href', 'https://immo-agent-vienna.vercel.app/mcp');
  const xml = await (await request.get('/sitemap.xml')).text();
  expect(xml).toContain('/mcp</loc>');
  expect(xml).not.toMatch(/\/admin|\/api|\/account/);
  expect(await (await request.get('/robots.txt')).text()).toContain('/sitemap.xml');
  await page.goto('/admin/demand');
  await expect(page.locator('meta[name=robots]')).toHaveAttribute('content', /noindex/);
});

test('waitlist records first-touch interest once, protected report and closed checkout', async ({ page, request, baseURL }) => {
  test.skip(!baseURL?.includes('localhost') || !!process.env.STRIPE_SECRET_KEY, 'local waitlist mode');
  const client = await MongoClient.connect('mongodb://127.0.0.1:27017/immo');
  const db = client.db();
  const email = unique() + '@example.org';
  try {
    expect((await request.post('/api/upgrade', { data: { email: { $ne: null } } })).status()).toBe(400);
    expect((await request.get('/api/admin/demand')).status()).toBe(401);
    expect((await request.post('/api/beta/checkout', { data: {} })).status()).toBe(503);
    await page.goto('/mcp?utm_source=test-beta');
    await page.getByLabel('Email address').fill(email);
    await page.locator('summary').click();
    await page.locator('textarea').fill('Compare rent');
    await page.getByRole('button', { name: 'Join the beta waitlist' }).click();
    await expect(page.getByRole('status')).toContainText('on the waitlist');
    const signup = await db.collection('upgrade_requests').findOne({ email });
    expect(signup?.mail.receipt).toMatchObject({ status: 'pending', attempts: 0, due: expect.any(Date) });
    expect(signup?.mail.owner).toEqual(signup?.mail.receipt);
    await db.collection('upgrade_requests').updateOne({ email }, { $set: { 'mail.receipt.status': 'sent' } });
    expect((await request.post('/api/upgrade', { data: { email: email.toUpperCase() } })).status()).toBe(200);
    const leads = await db.collection('upgrade_requests').find({ email }).toArray();
    expect(leads).toHaveLength(1);
    expect(leads[0].mail.receipt.status).toBe('sent');
    expect(leads[0]).toMatchObject({ interest: 'Compare rent', source: 'test-beta', monthlyEuro: 19 });
    if (process.env.ADMIN_PASSWORD) {
      await page.goto('/admin/demand');
      await page.getByLabel('Admin password').fill(process.env.ADMIN_PASSWORD);
      await page.getByRole('button', { name: 'View demand' }).click();
      await expect(page.getByText(email)).toBeVisible();
    }
  } finally {
    await db.collection('upgrade_requests').deleteMany({ email });
    await client.close();
  }
});

test('MCP requires paid activation and supports one-time claim, read tools, rotation and expiry', async ({ request, context, baseURL }) => {
  test.skip(!baseURL?.includes('localhost'), 'local test seat only');
  const client = await MongoClient.connect('mongodb://127.0.0.1:27017/immo');
  const seats = client.db().collection('mcp_seats');
  const claim = unique();
  const reservation = unique();
  const auth = (token: string) => ({ Authorization: 'Bearer ' + token });
  const call = (token: string, method: string, params: object = {}) => request.post('/api/mcp', {
    headers: { ...auth(token), Accept: 'application/json, text/event-stream' },
    data: { jsonrpc: '2.0', id: 1, method, params },
  });
  const invoke = async (token: string, method: string, params: object = {}) => {
    const res = await call(token, method, params);
    expect(res.status()).toBe(200);
    const text = await res.text();
    return JSON.parse(text.startsWith('event:') ? text.split('data: ')[1].split('\n')[0] : text).result;
  };

  try {
    expect((await call('fake', 'tools/list')).status()).toBe(401);
    expect((await request.post('/api/mcp', { headers: { Origin: 'https://example.net' } })).status()).toBe(403);
    await seats.insertOne({ reservation, state: 'reserved', claim_hash: hash(claim) });
    await context.addCookies([{ name: 'immo_checkout', value: claim, url: baseURL! }]);
    const claimKey = () => context.request.post('/api/beta/account', { data: { action: 'claim' } });
    expect((await claimKey()).status()).toBe(409);
    await seats.updateOne({ reservation }, { $set: { state: 'active', paid_until: new Date(Date.now() + 60000) } });
    const res = await claimKey();
    expect(res.status()).toBe(200);
    const { key, managementKey } = await res.json();
    expect(JSON.stringify(await seats.findOne({ reservation }))).not.toContain(key);
    expect((await claimKey()).status()).toBe(401);
    expect((await call(managementKey, 'tools/list')).status()).toBe(401);
    expect((await invoke(key, 'initialize', { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'test', version: '1' } })).serverInfo.name).toBe('immo-scouter-vienna');
    const { tools } = await invoke(key, 'tools/list');
    expect(tools).toHaveLength(5);
    for (const tool of tools) {
      expect(tool.annotations.readOnlyHint).toBe(true);
      const args = tool.name === 'benchmark_apartment' ? { district: '1020', area_m2: 65, asking_price_eur: 390000 }
        : tool.name === 'district_history' ? { district: '1020' } : {};
      const result = await invoke(key, 'tools/call', { name: tool.name, arguments: args });
      expect(result.structuredContent.basis).toContain('advertised');
      expect(JSON.stringify(result)).not.toMatch(/email|address|key_hash|user_id|phone/);
    }
    const invalid = await invoke(key, 'tools/call', { name: 'compare_districts', arguments: { districts: [{ $ne: null }] } });
    expect(invalid.isError).toBe(true);
    const rotate = (token: string) => request.post('/api/beta/account', { headers: auth(token), data: { action: 'rotate' } });
    expect((await rotate(key)).status()).toBe(401);
    const replacement = (await (await rotate(managementKey)).json()).key;
    expect((await call(key, 'tools/list')).status()).toBe(401);
    expect((await call(replacement, 'tools/list')).status()).toBe(200);
    await seats.updateOne({ reservation }, { $set: { paid_until: new Date(0) } });
    expect((await call(replacement, 'tools/list')).status()).toBe(401);
  } finally {
    await seats.deleteOne({ reservation });
    await client.close();
  }
});
