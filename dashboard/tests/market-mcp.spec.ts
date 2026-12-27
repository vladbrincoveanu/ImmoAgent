import { expect, test } from '@playwright/test';
import { MongoClient } from 'mongodb';
import { createHash, randomBytes } from 'node:crypto';

const uri = process.env.MONGODB_URI || 'mongodb://127.0.0.1:27017/immo';
const endpoint = '/api/stats/market';
const hash = (value: string) => createHash('sha256').update(value).digest('hex');

for (const owner of [true, false]) {
  test(`an ${owner ? 'operator' : 'active subscriber'} MCP key opens only the Market report and follows revocation`, async ({ page, context }) => {
    test.skip(!/^mongodb:\/\/(localhost|127\.0\.0\.1)[:/]/.test(uri), 'uses isolated local credentials');
    const client = await MongoClient.connect(uri);
    const db = client.db('immo');
    const keys = db.collection<{ _id: string; key_hash: string; state?: string; paid_until?: Date }>(owner ? 'mcp_owner_keys' : 'mcp_seats');
    const key = (owner ? 'immo_mcp_owner_' : 'immo_mcp_') + randomBytes(32).toString('base64url');
    const id = owner ? 'owner' : randomBytes(16).toString('hex');
    const key_hash = hash(key);
    const headers = { Authorization: 'Bearer ' + key };
    const url = 'https://fixture.invalid/' + randomBytes(16).toString('hex');
    try {
      if (owner) test.skip(!!await keys.findOne({ _id: id }), 'an existing local operator key must be left intact');
      await keys.insertOne({ _id: id, key_hash, ...(!owner && { state: 'active', paid_until: new Date(Date.now() + 120000) }) });
      await db.collection('listings').insertOne({ bezirk: '1010', area_m2: 60, price_total: 360000, url,
        title: 'Private fixture title', agency_name: 'Private fixture agency', processed_at: new Date(), first_scraped_at: new Date() });
      const response = await page.request.post('/api/mcp', { headers: { ...headers, Accept: 'application/json, text/event-stream' },
        data: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'market_insights', arguments: { district: '1010', size: 'medium' } } } });
      const text = await response.text();
      const result = JSON.parse(text.startsWith('event:') ? text.split('data: ')[1].split('\n')[0] : text).result;
      expect(result?.structuredContent).toMatchObject({ district: '1010', size: 'medium' });
      expect(result.structuredContent.months).toHaveLength(13);
      expect(result.structuredContent.months.at(-1)).toMatchObject({ partial: true });
      expect(text).not.toContain('Private fixture');

      expect((await page.request.post(endpoint, { headers: { ...headers, Origin: 'https://example.org' } })).status()).toBe(403);
      await page.goto('/dashboard/taken?district=1010');
      await page.getByText('Open the Pro market dashboard').click();
      await page.getByLabel(/MCP key/).fill(key);
      await page.getByRole('button', { name: 'Open market dashboard' }).click();
      await expect(page.getByRole('heading', { name: 'Monthly trends' })).toBeVisible();
      const session = (await context.cookies()).find(c => c.name === 'immo_market_report');
      expect(session?.httpOnly).toBe(true);
      expect(session?.path).toBe(endpoint);
      expect((await context.cookies()).find(c => c.name === 'immo_market')?.path).toBe('/dashboard/taken');
      expect((await page.request.delete(endpoint, { headers: { Origin: 'https://example.org' } })).status()).toBe(403);
      expect(session?.value).not.toContain(key);
      expect(JSON.stringify(await keys.findOne({ key_hash }))).not.toContain(key);
      await page.reload();
      await expect(page.getByRole('heading', { name: 'Monthly trends' })).toBeVisible();
      const report = await (await page.request.get(endpoint + '?district=1010&size=medium')).json();
      expect(report.active).toBeGreaterThan(0);
      expect(result.structuredContent).toMatchObject({ active: report.active, median_asking_eur_per_m2: report.liveAsk });
      expect((await page.request.get('/api/saved-searches/alert')).status()).toBe(402);
      expect((await page.request.get('/api/stats/taken')).status()).toBe(402);
      expect((await page.request.post('/api/beta/account', { headers, data: { action: 'alerts' } })).status()).toBe(401);
      await page.getByRole('button', { name: 'Sign out' }).click();
      await page.getByText('Open the Pro market dashboard').click();
      await expect(page.getByLabel(/MCP key/)).toBeVisible();
      expect((await context.cookies()).some(c => c.name.startsWith('immo_market'))).toBe(false);
      await context.addCookies([session!]);
      expect((await page.request.get(endpoint)).status()).toBe(402);
      expect((await page.request.post(endpoint, { headers })).status()).toBe(200);
      expect((await page.request.get(endpoint)).status()).toBe(200);
      await keys.updateOne({ key_hash }, { $set: owner ? { key_hash: 'rotated-' + key_hash } : { paid_until: new Date(0) } });
      expect((await page.request.get(endpoint)).status()).toBe(402);
      await page.reload();
      await page.getByText('Open the Pro market dashboard').click();
      await expect(page.getByLabel(/MCP key/)).toBeVisible();
      expect((await page.request.post(endpoint, { headers })).status()).toBe(401);
    } finally {
      await db.collection('listings').deleteOne({ url });
      await keys.deleteOne({ _id: id, key_hash: { $in: [key_hash, 'rotated-' + key_hash] } });
      await client.close();
    }
  });
}

test('Market sessions expire independently, share the key quota and do not count as MCP client use', async ({ context }) => {
  test.skip(!/^mongodb:\/\/(localhost|127\.0\.0\.1)[:/]/.test(uri), 'uses isolated local credentials');
  const client = await MongoClient.connect(uri);
  const keys = client.db('immo').collection('mcp_seats');
  const key = 'immo_mcp_' + randomBytes(32).toString('base64url');
  const key_hash = hash(key);
  const headers = { Authorization: 'Bearer ' + key };
  const signIn = () => context.request.post(endpoint, { headers });
  const session = async () => (await context.cookies()).find(c => c.name === 'immo_market_report')!;
  try {
    await keys.insertOne({ key_hash, state: 'active', paid_until: new Date(Date.now() + 120000) });
    expect((await signIn()).status()).toBe(200);
    const first = await session();
    expect(first.expires - Date.now() / 1000).toBeCloseTo(7 * 86400, -1);
    for (let i = 0; i < 5; i++) expect((await signIn()).status()).toBe(200);
    const latest = await session();
    const record = await keys.findOne({ key_hash });
    expect(record?.market_sessions).toHaveLength(5);
    expect(record?.calls).toBeUndefined();
    expect(record?.last_used).toBeUndefined();
    await context.addCookies([first]);
    expect((await context.request.get(endpoint)).status()).toBe(402);
    await context.addCookies([latest]);
    expect((await context.request.get(endpoint)).status()).toBe(200);
    expect((await keys.findOne({ key_hash }))?.calls).toBeUndefined();
    for (let attempt = 0; attempt < 2; attempt++) {
      const window = Math.floor(Date.now() / 60000);
      await keys.updateOne({ key_hash }, { $set: { requests: 60, window } });
      const read = await context.request.get(endpoint);
      const login = await signIn();
      if (!attempt && Math.floor(Date.now() / 60000) !== window) continue;
      expect(read.status()).toBe(429);
      expect(login.status()).toBe(429);
      break;
    }
    await keys.updateOne({ key_hash, 'market_sessions.digest': hash(latest.value) },
      { $set: { 'market_sessions.$.expires': new Date(0), requests: 0 } });
    expect((await context.request.get(endpoint)).status()).toBe(402);
  } finally {
    await keys.deleteOne({ key_hash });
    await client.close();
  }
});
