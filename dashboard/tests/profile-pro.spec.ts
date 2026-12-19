import { execFileSync } from 'node:child_process';
import { test as base, expect, type APIRequestContext } from '@playwright/test';
import { MongoClient } from 'mongodb';
import { createHash, randomBytes } from 'node:crypto';

const uri = process.env.MONGODB_URI || 'mongodb://localhost:27017/immo';
const random = () => randomBytes(32).toString('base64url');
const digest = (token: string) => createHash('sha256').update(token).digest('hex');
const alerts = '/api/saved-searches/alert';

const changeGrant = (action: 'grant' | 'suspend', id: string) => execFileSync(process.execPath,
  ['scripts/profile-pro.mjs', action, id], { env: { ...process.env, MONGODB_URI: uri }, stdio: 'pipe' });

const tools = (request: APIRequestContext, key: string) => request.post('/api/mcp', {
  headers: { Authorization: 'Bearer ' + key, Accept: 'application/json, text/event-stream' },
  data: { jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} },
});

const test = base.extend<{ profilePro: {
  useSession: (value: string) => Promise<void>;
  token: string; expired: string; unrelated: string;
  id: string; other: string;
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
    const useSession = (value: string) => context.addCookies([{ name: 'immo_session', value, url: baseURL! }]);
    try {
      await accounts.insertMany([
        { ...profile, _id: id, sessions: [{ digest: digest(token), expires }, { digest: digest(expired), expires: new Date(0) }] },
        { ...profile, _id: other, sessions: [{ digest: digest(unrelated), expires }] },
      ]);
      changeGrant('grant', id);
      await use({ useSession, token, expired, unrelated, id, other });
    } finally {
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
  await page.getByRole('button', { name: 'Create MCP key' }).click();
  const key = await page.getByText(/^immo_mcp_/).innerText();
  await page.goto('/account');
  await page.locator('summary').filter({ hasText: 'Delete account' }).click();
  await page.getByLabel('Type DELETE').fill('DELETE');
  await page.getByRole('button', { name: 'Delete account' }).click();
  await expect(page.getByText('alex@example.org')).toHaveCount(0);
  expect((await tools(page.request, key)).status()).toBe(401);
});
