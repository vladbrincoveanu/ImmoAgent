import { execFileSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { test, expect } from '@playwright/test';
import { MongoClient } from 'mongodb';

const uri = process.env.MONGODB_URI || 'mongodb://localhost:27017/immo';
const random = () => randomBytes(32).toString('base64url');
const digest = (token: string) => createHash('sha256').update(token).digest('hex');
const demand = '/api/admin/demand';
const preview = '/api/admin/backfill-bank-score?dry_run=true&limit=1';

test('admin access follows the granted profile and its live sessions only', async ({ context, page, baseURL }) => {
  test.skip(!baseURL?.includes('localhost') || !/^mongodb:\/\/(localhost|127\.0\.0\.1)[:/]/.test(uri));
  const client = await MongoClient.connect(uri);
  const db = client.db('immo');
  const accounts = db.collection<{ _id: string; sessions: { digest: string; expires: Date }[] }>('web_accounts');
  const id = 'acct_' + digest(random()), other = 'acct_' + digest(random());
  const token = random(), expired = random(), unrelated = random();
  const expires = new Date(Date.now() + 300000);
  const profile = { email: 'alex@example.org', name: 'Alex', created_at: new Date(), last_sign_in: new Date() };
  const signIn = (value: string) => context.addCookies([{ name: 'immo_session', value, url: baseURL! }]);
  const role = (action: 'grant' | 'revoke', target = id) => execFileSync(process.execPath,
    ['scripts/profile-admin.mjs', action, target], { env: { ...process.env, MONGODB_URI: uri }, stdio: 'pipe' });
  const origin = baseURL!;
  const marker = async () => (await (await page.request.get('/api/account')).json()).marker;
  try {
    await accounts.insertMany([
      { ...profile, _id: id, sessions: [{ digest: digest(token), expires }, { digest: digest(expired), expires: new Date(0) }] },
      { ...profile, _id: other, sessions: [{ digest: digest(unrelated), expires }] },
    ]);
    expect(() => role('grant', 'acct_' + digest(random()))).toThrow();
    role('grant');
    for (const value of [unrelated, expired]) {
      await signIn(value);
      expect((await page.request.get(demand)).status()).toBe(401);
      const headers = { origin, 'X-Immo-Profile': await marker() };
      expect((await page.request.post(preview, { headers })).status()).toBe(401);
      await page.goto('/admin');
      await expect(page).toHaveURL(/\/account$/);
      await expect(page.getByRole('heading', { name: 'Admin', exact: true })).toHaveCount(0);
    }
    await signIn(token);
    const headers = { origin, 'X-Immo-Profile': await marker() };
    expect((await page.request.post(preview, { headers: { ...headers, 'X-Admin-Secret': 'invalid' } })).status()).toBe(401);
    expect((await page.request.get(demand, { headers: { Authorization: 'Bearer invalid' } })).status()).toBe(401);
    expect((await page.request.get(demand, { headers: { 'X-Immo-Profile': 'stale' } })).status()).toBe(403);
    expect((await page.request.post(preview, { headers: { origin } })).status()).toBe(403);
    expect((await page.request.post(preview, { headers: { ...headers, origin: 'https://other.invalid' } })).status()).toBe(403);
    expect((await page.request.post(preview, { headers: { ...headers, 'X-Immo-Profile': 'stale' } })).status()).toBe(403);
    expect((await page.request.post('/api/admin/backfill-bank-score?dry_run=true&limit=0', { headers })).status()).toBe(400);
    expect((await page.request.get(demand, { headers: { origin: 'https://other.invalid' } })).status()).toBe(403);
    expect((await page.request.get(demand)).status()).toBe(200);
    await page.goto('/account');
    await page.getByRole('link', { name: 'Admin tools' }).click();
    await expect(page.getByRole('heading', { name: 'Bank scores' })).toBeVisible();
    const response = page.waitForResponse(r => r.url().includes('/api/admin/backfill-bank-score'));
    await page.getByRole('button', { name: 'Preview missing scores' }).click();
    expect(await (await response).json()).toMatchObject({ dry_run: true });
    await page.getByRole('link', { name: 'Pro demand' }).click();
    await expect(page.getByLabel('Admin password')).toHaveCount(0);
    await expect(page.getByRole('heading', { name: 'MCP feedback' })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Latest waitlist requests' })).toBeVisible();
    role('revoke');
    expect((await page.request.get(demand)).status()).toBe(401);
    expect((await page.request.post(preview, { headers })).status()).toBe(401);
    await page.reload();
    await expect(page.getByLabel('Admin password')).toBeVisible();
    role('grant');
    await page.goto('/account');
    await page.getByRole('button', { name: 'Sign out', exact: true }).click();
    await signIn(token);
    expect((await page.request.get(demand)).status()).toBe(401);
    expect((await page.request.post(preview, { headers })).status()).toBe(401);
  } finally {
    await accounts.deleteMany({ _id: { $in: [id, other] } });
    await client.close();
  }
});
