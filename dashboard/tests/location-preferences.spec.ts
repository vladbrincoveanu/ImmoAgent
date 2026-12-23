import { test, expect } from '@playwright/test';
import { MongoClient } from 'mongodb';
import { createHash, randomBytes } from 'node:crypto';

const uri = process.env.MONGODB_URI || 'mongodb://localhost:27017/immo';
const digest = (token: string) => createHash('sha256').update(token).digest('hex');

test('area choices saved before the panel was removed no longer apply, while a corrected address does', async ({ page, baseURL }) => {
  test.skip(!baseURL?.includes('localhost') || !/^mongodb:\/\/(localhost|127\.0\.0\.1)[:/]/.test(uri));
  const client = await MongoClient.connect(uri);
  const accounts = client.db('immo').collection<{ _id: string }>('web_accounts');
  const token = randomBytes(32).toString('base64url');
  const _id = 'acct_' + digest(token);
  const addresses = { ['a'.repeat(24)]: 'Praterstraße 1' };
  try {
    await accounts.insertOne({ _id, name: 'Anna Test', email: 'anna@example.org', created_at: new Date(), last_sign_in: new Date(),
      sessions: [{ digest: digest(token), expires: new Date(Date.now() + 300000) }],
      ranking: { districts: { 1010: 15 }, graetzl: { 201: 0 }, addresses } } as never);
    await page.context().addCookies([{ name: 'immo_session', value: token, url: baseURL! }]);

    const saved = page.waitForResponse(r => r.url().endsWith('/api/account/ranking'));
    await page.goto('/dashboard');
    expect(await (await saved).json()).toEqual({ addresses });
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    await expect(page.getByText('Location preferences')).toHaveCount(0);
  } finally {
    await accounts.deleteOne({ _id });
    await client.close();
  }
});
