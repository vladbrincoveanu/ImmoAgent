import { test, expect } from '@playwright/test';
import { MongoClient } from 'mongodb';
import { createHash, randomBytes } from 'node:crypto';

const alerts = '/api/saved-searches/alert';

test('free and forged sessions cannot subscribe, read, test or delete alerts', async ({ context, page, baseURL }) => {
  await context.addCookies([{ name: 'immo_alerts', value: 'bogus', url: baseURL! }]);
  await page.goto('/alerts');
  await expect(page.getByTestId('alerts-locked')).toBeVisible();
  await expect(page.getByTestId('alert-form')).toHaveCount(0);
  await expect(page.getByRole('link', { name: 'Explore Pro' })).toHaveAttribute('href', '/mcp#access');
  const id = '507f1f77bcf86cd799439011';
  expect((await page.request.get(alerts + '/telegram')).status()).toBe(402);
  expect((await page.request.get(alerts)).status()).toBe(402);
  expect((await page.request.post(alerts, { data: { telegram_chat_id: '-100123456' } })).status()).toBe(402);
  expect((await page.request.post(alerts + '/test', { data: { id } })).status()).toBe(402);
  expect((await page.request.delete(alerts + '?id=' + id)).status()).toBe(402);
});

test('entitlement failure shows retry without exposing the create form', async ({ page }) => {
  await page.route('**/api/me', route => route.fulfill({ status: 503, json: {} }));
  await page.goto('/alerts');
  await expect(page.locator('main').getByRole('alert')).toContainText('Could not load');
  await expect(page.getByTestId('alert-form')).toHaveCount(0);
  await page.unroute('**/api/me');
  await page.getByRole('button', { name: 'Try again' }).click();
  await expect(page.getByTestId('alerts-locked')).toBeVisible();
});

test('one live device cannot extend another device’s expired session', async ({ context, baseURL }) => {
  test.skip(!baseURL?.includes('localhost'), 'isolated local seats');
  const client = await MongoClient.connect(process.env.MONGODB_URI || 'mongodb://127.0.0.1:27017/immo');
  const seats = client.db('immo').collection('mcp_seats');
  const reservation = randomBytes(32).toString('base64url');
  const token = randomBytes(32).toString('base64url');
  const expires = new Date(Date.now() + 120000);
  const digest = (s: string) => createHash('sha256').update(s).digest('hex');
  try {
    await seats.insertOne({ reservation, state: 'active', paid_until: expires, alert_sessions: [
      { digest: digest(token), expires: new Date(0) }, { digest: digest('other-device'), expires },
    ] });
    await context.addCookies([{ name: 'immo_alerts', value: token, url: baseURL! }]);
    expect((await context.request.get(alerts)).status()).toBe(402);
    expect((await context.request.post(alerts, { data: { pro_reservation: reservation, telegram_chat_id: '-100123456' } })).status()).toBe(402);
    await seats.updateOne({ reservation }, { $set: { 'alert_sessions.0.expires': expires } });
    expect((await context.request.get(alerts)).status()).toBe(200);
    expect((await context.request.get(alerts, { headers: { origin: 'https://other.invalid' } })).status()).toBe(402);
  } finally {
    await seats.deleteOne({ reservation });
    await client.close();
  }
});

test('paid members restore access, see only their own alerts and lose access on suspension', async ({ page, baseURL }) => {
  test.skip(!baseURL?.includes('localhost'), 'isolated local seats');
  const client = await MongoClient.connect(process.env.MONGODB_URI || 'mongodb://127.0.0.1:27017/immo');
  const seats = client.db('immo').collection('mcp_seats');
  const subs = client.db('immo').collection('alert_subscriptions');
  const reservation = randomBytes(16).toString('hex');
  const key = 'immo_owner_' + randomBytes(32).toString('base64url');
  const other = reservation + '-other';
  try {
    await seats.insertOne({ reservation, owner_hash: createHash('sha256').update(key).digest('hex'),
      state: 'active', paid_until: new Date(Date.now() + 120000) });
    const { insertedId } = await subs.insertOne({ pro_reservation: other, kind: 'mygewo' });
    await page.goto('/coop/private');
    await page.getByRole('link', { name: /Co-op alerts/ }).click();
    const signin = async () => {
      await page.getByLabel('Management key').fill(key);
      await page.getByRole('button', { name: 'Open my alerts' }).click();
      await expect(page.getByTestId('alert-form')).toBeVisible();
    };
    await signin();
    await expect(page.getByTestId('alert-private-only')).toBeChecked();
    await expect(page.getByTestId('alerts-empty')).toBeVisible();
    await page.goto('/mcp');
    await expect(page.getByRole('heading', { name: 'Pro is active' })).toBeVisible();
    await expect(page.locator('#access')).toHaveCount(0);
    await page.goto('/alerts?feed=private');
    const cookie = (await page.context().cookies()).find(c => c.name === 'immo_alerts')!;
    expect(cookie.httpOnly).toBe(true);
    expect(JSON.stringify(await seats.findOne({ reservation }))).not.toContain(cookie.value);
    expect((await page.request.delete(alerts + '?id=' + insertedId)).status()).toBe(404);
    expect((await page.request.post(alerts + '/test', { data: { id: String(insertedId) } })).status()).toBe(404);
    const invalid = await page.request.post(alerts, { data: { email: 'invalid' } });
    expect(invalid.status()).toBe(400);
    await page.getByLabel('District').selectOption('1020');
    await page.getByTestId('alert-max-contribution').fill('0');
    await page.getByTestId('alert-chatid').fill('-100123456');
    await page.getByTestId('alert-submit').click();
    await expect(page.getByTestId('alert-item')).toHaveCount(1);
    expect(await subs.findOne({ pro_reservation: reservation })).toMatchObject({
      kind: 'coop_private', filters: { district: '1020', max_contribution: 0 },
    });
    await page.getByRole('button', { name: 'Sign out' }).click();
    await expect(page.getByTestId('alerts-locked')).toBeVisible();
    expect((await page.request.get(alerts)).status()).toBe(402);
    await signin();
    await expect(page.getByTestId('alert-item')).toHaveCount(1);
    await seats.updateOne({ reservation }, { $set: { state: 'suspended' } });
    expect((await page.request.get(alerts)).status()).toBe(402);
    await page.reload();
    await expect(page.getByTestId('alerts-locked')).toBeVisible();
  } finally {
    await subs.deleteMany({ pro_reservation: { $in: [reservation, other] } });
    await seats.deleteOne({ reservation });
    await client.close();
  }
});

test('email confirmation from another device requires the original active reservation', async ({ request, baseURL }) => {
  test.skip(!baseURL?.includes('localhost'), 'isolated local seats');
  const client = await MongoClient.connect(process.env.MONGODB_URI || 'mongodb://127.0.0.1:27017/immo');
  const seats = client.db('immo').collection('mcp_seats');
  const subs = client.db('immo').collection('alert_subscriptions');
  const reservation = randomBytes(16).toString('hex');
  const token = randomBytes(24).toString('hex');
  const confirm = async () => {
    const response = await request.get('/api/saved-searches/confirm?token=' + token, { maxRedirects: 0 });
    return new URL(response.headers().location).pathname + new URL(response.headers().location).search;
  };
  try {
    await subs.insertOne({ pro_reservation: reservation, confirmed: false, confirm_token: token });
    await seats.insertOne({ reservation, state: 'active', paid_until: new Date(0) });
    expect(await confirm()).toBe('/alerts');
    expect(await subs.findOne({ confirm_token: token })).toMatchObject({ confirmed: false });
    await seats.updateOne({ reservation }, { $set: { paid_until: new Date(Date.now() + 60000) } });
    expect(await confirm()).toBe('/?confirmed=ok');
    expect(await subs.findOne({ pro_reservation: reservation })).toMatchObject({ confirmed: true });
    expect(await confirm()).toBe('/?confirmed=already');
  } finally {
    await subs.deleteMany({ pro_reservation: reservation });
    await seats.deleteOne({ reservation });
    await client.close();
  }
});
