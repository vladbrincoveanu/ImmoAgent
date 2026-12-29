import { test, expect } from './streamed-page';
import { MongoClient } from 'mongodb';
import { createHash, randomBytes } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { initialKey } from '../lib/mcp/key-delivery';

const hash = (s: string) => createHash('sha256').update(s).digest('hex');
const unique = () => randomBytes(12).toString('hex');

test('pricing and contact are discoverable from free search, with public canonical pages', async ({ page, request }) => {
  await page.goto('/?utm_source=launch');
  await expect(page.getByRole('search', { name: 'Homes for sale' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Pro alerts and MCP' })).toHaveAttribute('href', '/mcp?utm_source=launch');
  await expect(page.getByRole('link', { name: 'Contact', exact: true })).toHaveAttribute('href', '/legal#contact');
  await page.getByRole('button', { name: 'Ask your assistant' }).click();
  await expect(page.getByText(/apartments for sale in 1020/)).toBeVisible();
  await page.getByRole('link', { name: 'Explore Pro' }).click();
  await expect(page).toHaveURL(/mcp\?utm_source=launch/);
  await expect(page.getByRole('heading', { level: 1 })).toContainText('Vienna homes for sale');
  await expect(page.locator('.pro-plan h2')).toHaveText('Immo-Wien Pro');
  await expect(page.locator('.pro-plan')).not.toContainText(/\bbeta\b/i);
  await expect(page.locator('.beta-rate')).toHaveText('€19 / month');
  await page.getByText('How do I send feedback?').click();
  await expect(page.getByText('POST https://immo-wien.xyz/api/mcp/feedback')).toBeVisible();
  await expect(page.getByText('send_feedback', { exact: true })).toBeVisible();
  await expect(page.locator('link[rel=canonical]')).toHaveAttribute('href', 'https://immo-wien.xyz/mcp');
  const xml = await (await request.get('/sitemap-pages.xml')).text();
  expect(xml).toContain('/mcp</loc>');
  expect(xml).not.toMatch(/\/admin|\/api|\/account/);
  expect(await (await request.get('/robots.txt')).text()).toContain('Sitemap: https://immo-wien.xyz/sitemap.xml');
  await page.goto('/admin/demand');
  await expect(page.locator('meta[name=robots]')).toHaveAttribute('content', /noindex/);
});

test('waitlist records first-touch interest once, protected report and closed checkout', async ({ page, request, baseURL }) => {
  test.skip(!baseURL?.includes('localhost') || !!process.env.STRIPE_SECRET_KEY, 'local waitlist mode');
  const client = await MongoClient.connect(process.env.MONGODB_URI || 'mongodb://127.0.0.1:27017/immo');
  const db = client.db('immo');
  const email = unique() + '@example.org';
  try {
    expect((await request.post('/api/upgrade', { data: { email: { $ne: null } } })).status()).toBe(400);
    expect((await request.get('/api/admin/demand')).status()).toBe(401);
    expect((await request.post('/api/beta/checkout', { data: {} })).status()).toBe(503);
    expect((await request.post('/api/beta/webhook', { data: {} })).status()).toBe(503);
    await page.goto('/mcp?utm_source=test-beta');
    await expect(page.getByText('Free waitlist. No spot reserved. We email your MCP key after payment.')).toBeVisible();
    await page.getByLabel('Email address').fill(email);
    await page.locator('#access summary').click();
    await page.locator('textarea').fill('Compare rent');
    await page.getByRole('button', { name: 'Join waitlist', exact: true }).click();
    await expect(page.locator('#access').getByRole('status')).toContainText('on the waitlist');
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

test('Owner provisioning keeps read access separate from beta seats and billing', async ({ request, baseURL }) => {
  test.skip(!baseURL?.includes('localhost'), 'isolated local owner key only');
  const uri = process.env.MONGODB_URI || 'mongodb://127.0.0.1:27017/immo';
  const client = await MongoClient.connect(uri);
  const owners = client.db('immo').collection<{ _id: string; key_hash: string; window?: number; requests?: number }>('mcp_owner_keys');
  const seats = client.db('immo').collection('mcp_seats');
  const command = (...args: string[]) => spawnSync(process.execPath, [
    resolve(__dirname, '../scripts/mcp-owner-key.mjs'), ...args,
  ], { encoding: 'utf8', env: { ...process.env, MONGODB_URI: uri } });
  const call = (key: string) => request.post('/api/mcp', {
    headers: { Authorization: 'Bearer ' + key, Accept: 'application/json, text/event-stream' },
    data: { jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} },
  });
  let currentHash = '';
  try {
    const before = await seats.countDocuments();
    const created = command('create', '--stdout');
    expect(created.status).toBe(0);
    const key = created.stdout;
    currentHash = hash(key);
    expect(key).toMatch(/^immo_mcp_owner_[a-zA-Z0-9_-]{43}$/);
    const stored = await owners.findOne({ _id: 'owner' });
    expect(stored?.key_hash).toBe(currentHash);
    expect(JSON.stringify(stored)).not.toContain(key);
    expect(command('create', '--stdout').status).not.toBe(0);
    expect((await call('immo_mcp_owner_' + 'X'.repeat(43))).status()).toBe(401);
    expect((await call(key)).status()).toBe(200);
    for (const action of ['rotate', 'portal']) {
      expect((await request.post('/api/beta/account', {
        headers: { Authorization: 'Bearer ' + key }, data: { action },
      })).status()).toBe(401);
    }
    // Retry once if the server clock rolls to the next minute during the request.
    for (let attempt = 0; attempt < 2; attempt++) {
      const window = Math.floor(Date.now() / 60000);
      await owners.updateOne({ key_hash: currentHash }, { $set: { requests: 60, window } });
      const response = await call(key);
      const notification = await request.post('/api/mcp', {
        headers: { Authorization: 'Bearer ' + key, Accept: 'application/json, text/event-stream' },
        data: { jsonrpc: '2.0', method: 'notifications/initialized' },
      });
      const feedback = await request.post('/api/mcp/feedback', { headers: { Authorization: 'Bearer ' + key }, data: {} });
      if (!attempt && Math.floor(Date.now() / 60000) !== window) continue;
      expect(feedback.status()).toBe(429);
      expect(Number(feedback.headers()['retry-after'])).toBeGreaterThan(0);
      expect(notification.status()).toBe(429);
      expect(Number(notification.headers()['retry-after'])).toBeGreaterThan(0);
      expect(await notification.text()).toBe('');
      expect(response.status()).toBe(429);
      const delay = Number(response.headers()['retry-after']);
      expect(delay).toBeGreaterThanOrEqual(1);
      expect(delay).toBeLessThanOrEqual(60);
      expect(await response.json()).toMatchObject({
        jsonrpc: '2.0', id: 1, error: { code: expect.any(Number), message: expect.stringMatching(/rate limit/i),
          data: { retry_after_seconds: delay } },
      });
      break;
    }
    const rotated = command('rotate', '--stdout');
    expect(rotated.status).toBe(0);
    currentHash = hash(rotated.stdout);
    expect((await call(key)).status()).toBe(401);
    expect((await call(rotated.stdout)).status()).toBe(200);
    expect(await seats.countDocuments()).toBe(before);
    expect(command('revoke').status).toBe(0);
    expect((await call(rotated.stdout)).status()).toBe(401);
    expect(command('rotate', '--stdout').status).not.toBe(0);
  } finally {
    if (currentHash) await owners.deleteOne({ _id: 'owner', key_hash: currentHash });
    await client.close();
  }
});

test('a queued MCP key works before browser claim and rotation cancels outstanding mail', async ({ page, context, baseURL }) => {
  test.skip(!baseURL?.includes('localhost'), 'local test seat only');
  const client = await MongoClient.connect(process.env.MONGODB_URI || 'mongodb://127.0.0.1:27017/immo');
  const seats = client.db('immo').collection('mcp_seats');
  const claim = unique();
  const reservation = unique();
  const key = initialKey(reservation);
  const tools = () => context.request.post('/api/mcp', {
    headers: { Authorization: 'Bearer ' + key, Accept: 'application/json, text/event-stream' },
    data: { jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} },
  });
  try {
    await seats.insertOne({ reservation, state: 'active', claim_hash: hash(claim), key_hash: hash(key),
      key_mail: { status: 'queued', payload: 'sealed' }, paid_until: new Date(Date.now() + 60000) });
    expect((await tools()).status()).toBe(200);
    await context.addCookies([{ name: 'immo_checkout', value: claim, url: baseURL! }]);
    await page.goto('/mcp/account');
    await expect(page.getByText(/After payment, we email your MCP key/)).toBeVisible();
    await page.getByRole('button', { name: 'Show my keys' }).click();
    await expect(page.getByText(key, { exact: true })).toBeVisible();
    await expect(page.getByText(/^immo_owner_/)).toBeVisible();
    expect((await seats.findOne({ reservation }))?.key_mail?.status).toBe('queued');
    expect((await tools()).status()).toBe(200);
    expect((await context.request.post('/api/beta/account', { data: { action: 'claim' } })).status()).toBe(401);
    const owner = await page.getByText(/^immo_owner_/).innerText();
    expect((await context.request.post('/api/beta/account', {
      headers: { Authorization: 'Bearer ' + owner }, data: { action: 'rotate' },
    })).status()).toBe(200);
    expect((await seats.findOne({ reservation }))?.key_mail).toBeUndefined();
    expect((await tools()).status()).toBe(401);
  } finally {
    await seats.deleteOne({ reservation });
    await client.close();
  }
});

test('Customer MCP requires paid activation and supports one-time claim, read tools, rotation and expiry', async ({ request, context, baseURL }) => {
  test.skip(!baseURL?.includes('localhost'), 'local test seat only');
  const client = await MongoClient.connect(process.env.MONGODB_URI || 'mongodb://127.0.0.1:27017/immo');
  const seats = client.db('immo').collection('mcp_seats');
  const claim = unique();
  const email = unique() + '@example.org';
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
    const alerts = '/api/saved-searches/alert';
    expect((await context.request.get(alerts)).status()).toBe(200);
    expect((await request.post('/api/beta/account', { headers: auth(key), data: { action: 'alerts' } })).status()).toBe(401);
    expect((await call(managementKey, 'tools/list')).status()).toBe(401);
    expect((await invoke(key, 'initialize', { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'test', version: '1' } })).serverInfo)
      .toMatchObject({ name: 'immo-scouter-vienna', title: 'Immo-Wien' });
    const { tools } = await invoke(key, 'tools/list');
    expect(tools).toHaveLength(11);
    expect(tools.some((t: { name: string }) => t.name === 'market_insights')).toBe(true);
    expect(tools.find((t: { name: string }) => t.name === 'send_feedback')?.annotations)
      .toMatchObject({ readOnlyHint: false, destructiveHint: false });
    for (const tool of tools) {
      if (tool.name === 'send_feedback') continue;
      expect(tool.annotations.readOnlyHint).toBe(true);
      const charge = { unit_reference: 'A', amount_cents: 20400, month: '2026-10', basis: 'full_unit_total_gross' };
      const args = tool.name === 'screen_purchase' ? { property_cap_eur: 300000, advert: {
        headline_eur: 299000, source: 'advert', evidence_location: 'p. 1', observed_on: '2026-10-12',
      } } : tool.name === 'compare_monthly_charges' ? { same_inclusions: true,
        first: { ...charge, source_and_page: 'A p1' }, second: { ...charge, source_and_page: 'B p2' },
      } : tool.name === 'benchmark_apartment' ? { district: '1020', area_m2: 65, asking_price_eur: 390000 }
        : tool.name === 'district_history' ? { district: '1020' } : {};
      const result = await invoke(key, 'tools/call', { name: tool.name, arguments: args });
      expect(result.structuredContent.basis).toMatch(/advertised|transcribed/i);
      expect(JSON.stringify(result)).not.toMatch(/email|address|key_hash|user_id|phone/);
    }
    const flats = client.db('immo').collection('listings');
    const sample = { title: 'Co-op example', bezirk: '1010', image_url: '/vienna-small.webp',
      price_total: 888, area_m2: 65, rooms: 3, is_genossenschaft: true, buyable: false, test: reservation };
    const transfer = { ...sample, address: 'Wien', own_funds: 7000, monthly_rent_eur: 888,
      coop_source: 'willhaben', coop_kind: 'private_transfer' };
    const fixtures = await flats.insertMany([{ ...sample, address: 'Schottengasse 1', own_funds: 0 }, { ...sample, own_funds: null },
      { ...sample, area_m2: 12, own_funds: 0 }, transfer, { ...transfer, image_url: null },
      { ...transfer, listing_status: 'taken' }, { ...transfer, title: null },
      { ...transfer, title: null, monthly_rent_eur: null, price_total: 19000 },
      { ...transfer, transfer_status: 'reserved' },
    ].map((row, i) => ({ ...row, url: `https://fixture.invalid/mcp/${reservation}/${i}` })));
    const search = async (source: string, cap: number, rent: number | null = 890) => (await invoke(key, 'tools/call', { name: 'search_coops',
      arguments: { source, districts: ['1010'], max_contribution_eur: cap, max_monthly_rent_eur: rent ?? undefined } })).structuredContent;
    const direct = await search('builder', 0);
    expect(direct.listings).toContainEqual(expect.objectContaining({ contribution_eur: 0,
      listing: expect.stringContaining(String(fixtures.insertedIds[0])) }));
    expect(direct.listings[0].transit).toMatchObject({ origin: 'exact', metro: { name: 'Schottentor' } });
    expect(direct.listings[0].neighbourhood).toMatchObject({
      places: { park: { name: 'Rockgarten' } }, with_kids: expect.stringMatching(/school/i),
    });
    expect(JSON.stringify(direct)).not.toMatch(/Schottengasse|coordinates|entrance_label/);
    for (const i of [1, 2, 3]) expect(JSON.stringify(direct)).not.toContain(String(fixtures.insertedIds[i]));
    const transfers = await search('private_transfer', 7000);
    for (const i of [3, 4, 6]) {
      expect(transfers.listings).toContainEqual(expect.objectContaining({ contribution_eur: 7000,
        listing: expect.stringContaining(String(fixtures.insertedIds[i])) }));
    }
    for (const i of [5, 7, 8]) expect(JSON.stringify(transfers)).not.toContain(String(fixtures.insertedIds[i]));
    expect(JSON.stringify(transfers)).not.toContain('Wien');
    const uncapped = await search('private_transfer', 7000, null);
    const legacy = String(fixtures.insertedIds[7]);
    expect(uncapped.listings.at(-1)).toMatchObject({ listing: expect.stringContaining(legacy), monthly_rent_eur: null });
    expect(JSON.stringify(await search('private_transfer', 7000, 25000))).not.toContain(legacy);
    const market = await invoke(key, 'tools/call', { name: 'compare_coops',
      arguments: { source: 'private_transfer', districts: ['1010'] } });
    expect(market.structuredContent.districts[0].monthly_rent_eur).toMatchObject({ n: 3, median: 888 });
    expect((await (await request.get('/api/listings/' + legacy)).json()).price_total).toBeNull();
    expect(await (await request.get('/dashboard/listings/' + legacy)).text()).toContain('Rent on request');
    expect(JSON.stringify(await search('private_transfer', 6000))).not.toContain(String(fixtures.insertedIds[3]));
    const invalid = await invoke(key, 'tools/call', { name: 'compare_districts', arguments: { districts: [{ $ne: null }] } });
    expect(invalid.isError).toBe(true);
    const submit = (data: object) => invoke(key, 'tools/call', { name: 'send_feedback', arguments: data });
    for (const message of ['  ', 'a'.repeat(1501), key, managementKey]) {
      expect((await submit({ message, email })).isError).toBe(true);
    }
    const note = { message: 'Please add floor plans ' + reservation, email, category: 'feature' };
    expect((await submit(note)).structuredContent).toEqual({ received: true });
    expect((await submit(note)).structuredContent).toEqual({ received: true });
    const inbox = client.db('immo').collection('mcp_feedback');
    const saved = await inbox.find({ email }).toArray();
    expect(saved).toHaveLength(1);
    expect(saved[0]).toMatchObject(note);
    expect(JSON.stringify(saved)).not.toContain(hash(key));
    if (process.env.ADMIN_PASSWORD) {
      const page = await context.newPage();
      await page.goto('/admin/demand');
      await page.getByLabel('Admin password').fill(process.env.ADMIN_PASSWORD);
      await page.getByRole('button', { name: 'View demand' }).click();
      await expect(page.getByText(note.message)).toBeVisible();
      await expect(page.getByText('Reply to ' + email)).toBeVisible();
    }
    for (let i = 0; i < 4; i++) expect((await submit({ message: 'Note ' + i, email })).structuredContent.received).toBe(true);
    expect((await submit({ message: 'Limit reached', email })).isError).toBe(true);
    expect(await inbox.countDocuments({ email })).toBe(5);
    const rotate = (token: string) => request.post('/api/beta/account', { headers: auth(token), data: { action: 'rotate' } });
    expect((await rotate(key)).status()).toBe(401);
    const replacement = (await (await rotate(managementKey)).json()).key;
    expect((await call(key, 'tools/list')).status()).toBe(401);
    expect((await call(replacement, 'tools/list')).status()).toBe(200);
    await seats.updateOne({ reservation }, { $set: { paid_until: new Date(0) } });
    expect((await call(replacement, 'tools/list')).status()).toBe(401);
    expect((await context.request.get(alerts)).status()).toBe(402);
  } finally {
    await client.db('immo').collection('listings').deleteMany({ test: reservation });
    await client.db('immo').collection('mcp_feedback').deleteMany({ email });
    await seats.deleteOne({ reservation });
    await client.close();
  }
});

test('the homepage accepts a campaign signup and previews an actual co-op when available', async ({ page, baseURL }) => {
  test.skip(!baseURL?.includes('localhost') || !!process.env.STRIPE_SECRET_KEY, 'local waitlist mode');
  const client = await MongoClient.connect(process.env.MONGODB_URI || 'mongodb://127.0.0.1:27017/immo');
  const db = client.db('immo');
  const email = unique() + '@example.org';
  const source = 'launch-' + unique();
  const url = 'https://fixture.invalid/landing/' + unique();
  try {
    const { insertedId } = await db.collection('listings').insertOne({
      url, is_genossenschaft: true, buyable: false, coop_source: 'bautraeger_direct', bezirk: '1030',
      image_url: '/vienna-small.webp', processed_at: Date.now() / 1000, area_m2: 66.5,
      rooms: 2, price_total: 765.25, own_funds: 13000,
    });
    // The new flat would otherwise wait for the homepage's five-minute refresh.
    expect((await page.request.get('/api/listings/top?refresh=1')).ok()).toBe(true);
    await page.goto('/?utm_source=' + source);
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Where can you buy in Vienna for €400,000?');
    await expect(page.getByRole('heading', { level: 2, name: /homes to buy/ })).toBeVisible();
    await page.getByRole('button', { name: 'Co-op alert' }).click();
    await expect(page.getByRole('group', { name: 'Pro examples' })).toContainText('€765.25/month');
    await expect(page.getByRole('link', { name: 'View this flat' })).toHaveAttribute('href', '/dashboard/listings/' + insertedId);
    await page.getByRole('button', { name: 'Ask your assistant' }).click();
    await expect(page.getByText(/apartments for sale in 1020/)).toContainText('€400,000');
    await expect(page.getByRole('link', { name: 'View this flat' })).toHaveCount(0);
    await page.getByLabel('Email address').fill(email);
    await page.getByRole('button', { name: 'Join waitlist' }).click();
    await expect(page.getByRole('status')).toContainText('on the waitlist');
    expect(await db.collection('upgrade_requests').findOne({ email })).toMatchObject({ source, monthlyEuro: 19 });
    expect(await db.collection<{ _id: string }>('mcp_funnel').findOne({ _id: source })).toMatchObject({ views: 1 });
  } finally {
    await db.collection('listings').deleteOne({ url });
    await db.collection('upgrade_requests').deleteOne({ email });
    await db.collection<{ _id: string }>('mcp_funnel').deleteOne({ _id: source });
    await client.close();
  }
});
