import { execFileSync } from 'node:child_process';
import { test as base, expect, type APIRequestContext } from '@playwright/test';
import { MongoClient } from 'mongodb';
import { createHash, randomBytes } from 'node:crypto';

const uri = process.env.MONGODB_URI || 'mongodb://localhost:27017/immo';
const random = () => randomBytes(32).toString('base64url');
const digest = (token: string) => createHash('sha256').update(token).digest('hex');
const alerts = '/api/saved-searches/alert';

const changeGrant = (action: 'grant' | 'suspend' | 'allow-derstandard' | 'deny-derstandard', id: string) => execFileSync(process.execPath,
  ['scripts/profile-pro.mjs', action, id], { env: { ...process.env, MONGODB_URI: uri }, stdio: 'pipe' });

const tools = (request: APIRequestContext, key: string) => request.post('/api/mcp', {
  headers: { Authorization: 'Bearer ' + key, Accept: 'application/json, text/event-stream' },
  data: { jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} },
});

const test = base.extend<{ profilePro: {
  useSession: (value: string) => Promise<void>;
  token: string; expired: string; unrelated: string;
  id: string; other: string; listingId: string;
} }>({
  profilePro: async ({ context, baseURL }, use) => {
    base.skip(!baseURL?.includes('localhost') || !/^mongodb:\/\/(localhost|127\.0\.0\.1)[:/]/.test(uri));
    const client = await MongoClient.connect(uri);
    const db = client.db('immo');
    const accounts = db.collection<{ _id: string; sessions: { digest: string; expires: Date }[] }>('web_accounts');
    const seats = db.collection<{ _id: number; account_id: string; reservation: string }>('mcp_seats');
    const id = 'acct_' + digest(random());
    const other = 'acct_' + digest(random());
    const token = random(), expired = random(), unrelated = random();
    const expires = new Date(Date.now() + 300000);
    const profile = { email: 'alex@example.org', name: 'Alex', created_at: new Date(), last_sign_in: new Date() };
    const url = 'https://immobilien.derstandard.at/detail/' + random();
    const useSession = (value: string) => context.addCookies([{ name: 'immo_session', value, url: baseURL! }]);
    try {
      await accounts.insertMany([
        { ...profile, _id: id, sessions: [{ digest: digest(token), expires }, { digest: digest(expired), expires: new Date(0) }] },
        { ...profile, _id: other, sessions: [{ digest: digest(unrelated), expires }] },
      ]);
      changeGrant('grant', id);
      // A permitted source keeps the web report populated independently of the excluded ad.
      await db.collection('listings').insertOne({
        url: 'https://fixture.invalid/' + id, source_enum: 'willhaben', title: 'Market ' + id, processed_at: new Date(),
        first_scraped_at: new Date(), bezirk: '1010', price_total: 410000, area_m2: 80, image_url: '/vienna-small.webp',
      });
      const { insertedId } = await db.collection('listings').insertOne({
        url, source_enum: 'derstandard', title: 'Test ' + id, processed_at: new Date(), first_scraped_at: new Date(),
        bezirk: '1010', price_total: 400000, area_m2: 80, image_url: '/vienna-small.webp',
      });
      await use({ useSession, token, expired, unrelated, id, other, listingId: String(insertedId) });
    } finally {
      await db.collection('listings').deleteMany({ url: { $in: [url, 'https://fixture.invalid/' + id] } });
      await accounts.deleteMany({ _id: { $in: [id, other] } });
      const seat = await seats.findOneAndDelete({ _id: 0, account_id: id });
      if (seat) await db.collection('alert_subscriptions').deleteMany({ pro_reservation: seat.reservation });
      await client.close();
    }
  },
});

test('only the linked Google profile can use its Pro alerts and Market history', async ({ context, page, profilePro }) => {
  const { token, expired, unrelated, useSession, id } = profilePro;
  expect(() => changeGrant('grant', profilePro.other)).toThrow();
  for (const value of [unrelated, expired]) {
    await useSession(value);
    expect((await page.request.get(alerts)).status()).toBe(402);
    expect((await page.request.get('/api/stats/taken')).status()).toBe(402);
  }
  await useSession(token);
  expect(await (await page.request.get('/api/me')).json()).toMatchObject({ is_pro: true });
  await page.goto('/account');
  await expect(page.getByText('Pro is active')).toBeVisible();
  await page.locator('main').getByRole('link', { name: 'My alerts' }).click();
  await expect(page.getByTestId('alert-form')).toBeVisible();
  await page.getByTestId('alert-chatid').fill('-100123456');
  await page.getByTestId('alert-submit').click();
  await expect(page.getByTestId('alert-item')).toHaveCount(1);
  await page.goto('/dashboard/taken');
  await expect(page.getByRole('heading', { name: 'Monthly trends' })).toBeVisible();
  expect((await page.request.get('/api/stats/taken')).status()).toBe(200);
  expect((await page.request.get('/api/admin/demand')).status()).toBe(401);
  if (process.env.ADMIN_PASSWORD) {
    const report = await page.request.get('/api/admin/demand', {
      headers: { Authorization: 'Bearer ' + process.env.ADMIN_PASSWORD },
    });
    expect((await report.json()).sources).not.toContainEqual(expect.objectContaining({ source: 'complimentary' }));
  }
  expect((await context.cookies()).some(c => c.name === 'immo_alerts')).toBe(false);
  changeGrant('suspend', id);
  expect((await page.request.get(alerts)).status()).toBe(402);
  changeGrant('grant', id);
  await page.goto('/account');
  await page.getByRole('button', { name: 'Sign out', exact: true }).click();
  await expect(page.getByText('alex@example.org')).toHaveCount(0);
  await useSession(token);
  expect((await page.request.get(alerts)).status()).toBe(402);
});

test('a complimentary profile uses Google sign-in in place of checkout and management keys', async ({ page, profilePro }) => {
  await profilePro.useSession(profilePro.token);
  await page.goto('/mcp');
  await expect(page.getByRole('heading', { name: 'Pro is active' })).toBeVisible();
  await expect(page.locator('#access')).toHaveCount(0);
  await expect(page.locator('main')).not.toContainText(/management key|after payment|billing/i);
  await page.locator('header').getByRole('link', { name: 'My alerts' }).click();
  await expect(page.getByTestId('alert-form')).toBeVisible();
  await page.getByRole('link', { name: 'Manage profile' }).click();
  await expect(page.getByRole('button', { name: 'Sign out', exact: true })).toBeVisible();
});

test('DER STANDARD stays unavailable to MCP even with a legacy personal grant or rotated key', async ({ page, profilePro, baseURL }) => {
  const { token, useSession, id, other, listingId } = profilePro;
  await useSession(token);
  const issue = async (action: 'profile-create' | 'profile-replace') => {
    const response = await page.request.post('/api/beta/account', {
      headers: { origin: baseURL!, 'X-Immo-Profile': digest('form/' + token) }, data: { action },
    });
    expect(response.status()).toBe(200);
    return (await response.json()).key;
  };
  const visible = async (key: string) => {
    const response = await page.request.post('/api/mcp', { headers: {
      Authorization: 'Bearer ' + key, Accept: 'application/json, text/event-stream',
    }, data: { jsonrpc: '2.0', id: 1, method: 'tools/call',
      params: { name: 'search_listings', arguments: { listing_id: listingId } } } });
    expect(response.status()).toBe(200);
    const raw = await response.text();
    const result = JSON.parse(raw.split('\n').find(line => line.startsWith('data:'))?.slice(5) ?? raw).result;
    return result.structuredContent.matched_listings;
  };
  const first = await issue('profile-create');
  expect(() => changeGrant('allow-derstandard', other)).toThrow();
  expect(await visible(first)).toBe(0);
  changeGrant('allow-derstandard', id);
  expect(await visible(first)).toBe(0);
  const next = await issue('profile-replace');
  expect((await tools(page.request, first)).status()).toBe(401);
  expect(await visible(next)).toBe(0);
  changeGrant('deny-derstandard', id);
  expect(await visible(next)).toBe(0);
});

test('the linked Google profile can issue and replace its own MCP key without a payment', async ({ page, profilePro, baseURL }) => {
  const { token, unrelated, useSession, id } = profilePro;
  const issue = (session: string, origin = baseURL!) => page.request.post('/api/beta/account', {
    headers: { origin, 'X-Immo-Profile': digest('form/' + session) }, data: { action: 'profile-create' },
  });
  await useSession(token);
  await page.goto('/account');
  await page.getByRole('link', { name: 'MCP key' }).click();
  await expect(page.getByLabel('Management key')).toHaveCount(0);
  await page.getByRole('button', { name: 'Create MCP key' }).click();
  const readKey = () => page.getByText(/^immo_mcp_/).innerText();
  const key = await readKey();
  changeGrant('grant', id);
  expect((await tools(page.request, key)).status()).toBe(200);
  expect((await issue(token)).status()).toBe(409);
  expect((await issue(unrelated)).status()).toBe(409);
  expect((await issue(token, 'https://other.invalid')).status()).toBe(403);
  await page.reload();
  await expect(page.getByText(/^immo_mcp_/)).toHaveCount(0);
  page.once('dialog', dialog => dialog.accept());
  await page.getByRole('button', { name: 'Replace MCP key' }).click();
  const replacement = await readKey();
  expect((await tools(page.request, key)).status()).toBe(401);
  expect((await tools(page.request, replacement)).status()).toBe(200);
  await useSession(unrelated);
  expect((await issue(unrelated)).status()).toBe(403);
  changeGrant('suspend', id);
  expect((await tools(page.request, replacement)).status()).toBe(401);
});

test('deleting the linked profile revokes the complimentary MCP key', async ({ page, profilePro }) => {
  await profilePro.useSession(profilePro.token);
  await page.goto('/mcp/account');
  // This account opens Market without a key.
  await expect(page.getByRole('form', { name: 'Open market dashboard' })).toHaveCount(0);
  await page.getByRole('button', { name: 'Create MCP key' }).click();
  const key = await page.getByText(/^immo_mcp_/).innerText();
  await page.goto('/account');
  await page.locator('summary').filter({ hasText: 'Delete account' }).click();
  await page.getByLabel('Type DELETE').fill('DELETE');
  await page.getByRole('button', { name: 'Delete account' }).click();
  await expect(page.getByText('alex@example.org')).toHaveCount(0);
  expect((await tools(page.request, key)).status()).toBe(401);
});
