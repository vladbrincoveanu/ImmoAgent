import { test, expect } from '@playwright/test';
import { MongoClient } from 'mongodb';

test.describe('free web features', () => {
  test('a late initial read cannot overwrite the first saved search cookie', async ({ request }) => {
    for (const path of ['/api/saved-searches', '/api/me']) {
      const read = await request.get(path);
      expect(read.status()).toBe(200);
      expect(read.headers()['set-cookie'] ?? '').not.toContain('immo_user=');
    }
    const saved = await request.post('/api/saved-searches', { data: { name: 'First save', params: {} } });
    expect(saved.status()).toBe(201);
    expect(saved.headers()['set-cookie']).toContain('immo_user=');
    const list = await request.get('/api/saved-searches');
    expect((await list.json()).items).toMatchObject([{ name: 'First save' }]);
  });

  test('saved searches have no plan limit', async ({ page }) => {
    await page.goto('/dashboard');
    for (let i = 1; i <= 3; i++) {
      const res = await page.request.post('/api/saved-searches', {
        data: { name: `gate test ${i}`, params: { minScore: '10' } },
      });
      expect(res.status(), `save #${i} should succeed`).toBe(201);
    }
    const fourth = await page.request.post('/api/saved-searches', {
      data: { name: 'gate test 4', params: {} },
    });
    expect(fourth.status()).toBe(201);
  });

  test('the fourth search is saved through the UI', async ({ page }) => {
    await page.goto('/dashboard');
    for (let i = 1; i <= 3; i++) {
      const res = await page.request.post('/api/saved-searches', {
        data: { name: `ui gate ${i}`, params: {} },
      });
      expect(res.status()).toBe(201);
    }
    page.on('dialog', (d) => d.accept('one too many'));
    await page.getByTestId('save-search-btn').click();
    await expect(page.getByTestId('saved-searches-toggle')).toHaveText('4');
    await expect(page.getByTestId('saved-searches-toggle')).toHaveAttribute('aria-expanded', 'true');
    await expect(page.getByText('one too many')).toBeVisible();
    await expect(page.getByLabel('Email for one too many')).toBeVisible();
  });

  test('anonymous Telegram alerts require Pro even with a valid email address', async ({ page }) => {
    const res = await page.request.post('/api/saved-searches/alert', { data: { email: 'gate-test@example.com', telegram_chat_id: '-100123456' } });
    expect(res.status()).toBe(402);
  });

  test('/api/me reports no quota', async ({ page }) => {
    await page.goto('/dashboard');
    const created = await page.request.post('/api/saved-searches', {
      data: { name: 'me test', params: {} },
    });
    expect(created.status()).toBe(201);
    const me = await page.request.get('/api/me');
    expect(me.status()).toBe(200);
    const body = await me.json();
    expect(body.is_pro).toBe(false);
    expect(body.saved_search_count).toBe(1);
    expect(body.saved_search_limit).toBeNull();
  });

  // Pro entitlement path — needs direct DB access to seed is_pro, so it only
  // runs against the local server (localhost Mongo). Skipped on prod runs.
  test('legacy Pro flag cannot activate paid alerts', async ({ page, baseURL, context }) => {
    test.skip(!baseURL?.includes('localhost'), 'requires local Mongo to seed a pro user');
    const proId = `u_protest${Date.now().toString(16)}`;
    const client = new MongoClient(process.env.MONGODB_URI || 'mongodb://localhost:27017/immo');
    await client.connect();
    await client.db('immo').collection('users').updateOne(
      { _id: proId as never },
      { $set: { is_pro: true }, $setOnInsert: { created_at: new Date() } },
      { upsert: true },
    );
    await client.close();
    await context.addCookies([{ name: 'immo_user', value: proId, url: baseURL! }]);

    await page.goto('/dashboard');
    for (let i = 1; i <= 4; i++) {
      const res = await page.request.post('/api/saved-searches', {
        data: { name: `pro save ${i}`, params: {} },
      });
      expect(res.status(), `pro save #${i}`).toBe(201);
    }
    const me = await page.request.get('/api/me');
    expect((await me.json()).is_pro).toBe(false);
    const alert = await page.request.post('/api/saved-searches/alert', {
      data: { email: 'pro-test@example.com', telegram_chat_id: '-100123456', params: {}, frequency: 'daily' },
    });
    expect(alert.status()).toBe(402);
  });
});
