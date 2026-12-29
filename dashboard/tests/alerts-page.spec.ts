import { test, expect } from '@playwright/test';

import { MongoClient } from 'mongodb';
import { createHash, randomBytes } from 'node:crypto';

test.beforeEach(async ({ context, baseURL }, info) => {
  test.skip(!baseURL?.includes('localhost'), 'local subscriptions only');
  const db = await MongoClient.connect(process.env.MONGODB_URI || 'mongodb://127.0.0.1:27017/immo');
  const token = randomBytes(32).toString('hex');
  const expires = new Date(Date.now() + 120000);
  await db.db('immo').collection('mcp_seats').insertOne({
    reservation: info.testId, state: 'active', paid_until: expires,
    alert_sessions: [{ digest: createHash('sha256').update(token).digest('hex'), expires }],
  });
  await db.close();
  await context.addCookies([{ name: 'immo_alerts', value: token, url: baseURL! }]);
});

test.afterEach(async ({ baseURL }, info) => {
  if (!baseURL?.includes('localhost')) return;
  const db = await MongoClient.connect(process.env.MONGODB_URI || 'mongodb://127.0.0.1:27017/immo');
  await db.db('immo').collection('mcp_seats').deleteMany({ reservation: info.testId });
  await db.db('immo').collection('alert_subscriptions').deleteMany({ pro_reservation: info.testId });
  await db.close();
});

const ALERT_API = '**/api/saved-searches/alert';

test('only one concurrent create can take the last slot and deleting a rule frees it', async ({ page }, info) => {
  const client = await MongoClient.connect(process.env.MONGODB_URI || 'mongodb://127.0.0.1:27017/immo');
  const alerts = client.db('immo').collection('alert_subscriptions');
  const scope = { pro_reservation: info.testId };
  const url = '/api/saved-searches/alert';
  const create = () => page.request.post(url, { data: { telegram_chat_id: '-100123456' } });
  try {
    const seed = await alerts.insertMany(Array.from({ length: 49 }, () => ({ ...scope, kind: 'mygewo' })));
    const responses = await Promise.all([create(), create()]);
    expect(responses.map(r => r.status()).sort()).toEqual([201, 409]);
    expect(await alerts.countDocuments(scope)).toBe(50);
    expect((await page.request.delete(url + '?id=' + seed.insertedIds[0])).status()).toBe(200);
    expect((await create()).status()).toBe(201);
    expect(await alerts.countDocuments(scope)).toBe(50);
  } finally { await client.close(); }
});

test('pages only this member’s alerts and reports confirmation progress without exposing mail secrets', async ({ page }, info) => {
  const db = await MongoClient.connect(process.env.MONGODB_URI || 'mongodb://127.0.0.1:27017/immo');
  try {
    await db.db('immo').collection('alert_subscriptions').insertMany(Array.from({ length: 21 }, (_, i) => ({
      pro_reservation: info.testId, kind: 'mygewo', email: 'tenant@example.org', confirmed: false,
      keywords: ['Unit ' + i], confirm_token: 'hidden-token', created_at: new Date(1700000000000 + i),
      mail: { confirmation: { status: i === 0 ? 'failed' : 'retrying', lease: 'hidden-lease' } },
    })));
  } finally { await db.close(); }
  const url = '/api/saved-searches/alert';
  const first = await (await page.request.get(url)).json();
  expect(first.items).toHaveLength(20);
  expect(JSON.stringify(first)).not.toMatch(/hidden-token|hidden-lease|pro_reservation/);
  expect((await page.request.get(url + '?cursor=bad')).status()).toBe(400);
  await page.goto('/alerts');
  const items = page.getByTestId('alert-item');
  await expect(items).toHaveCount(20);
  await expect(items.first()).toContainText('Unit 20');
  await expect(items.first()).toContainText('retrying');
  const more = page.getByRole('button', { name: 'Load more alerts' });
  await more.click();
  await expect(items).toHaveCount(21);
  await expect(items.last()).toContainText('Unit 0');
  await expect(items.last()).toContainText('confirmation failed');
  await expect(more).toHaveCount(0);
});

/** One stored alert, in the shape GET returns. */
const STORED = {
  _id: '507f1f77bcf86cd799439011',
  kind: 'keyword',
  keywords: ['Ablöse', 'Nachmieter'],
  keyword: 'Ablöse',
  filters: { min_area: 60, max_area: 90, max_price: 900 },
  email: null,
  telegram_chat_id: '-100123456',
  confirmed: true,
  created_at: null,
};

const EMAIL_ONLY_STORED = {
  ...STORED,
  email: 'u@example.at',
  telegram_chat_id: null,
  confirmed: true,
};

const TELEGRAM_WITH_UNCONFIRMED_EMAIL_STORED = {
  ...STORED,
  email: 'u@example.at',
  confirmed: false,
};

test('alerts page renders the create form with every filter', async ({ page }) => {
  await page.goto('/alerts');
  await expect(page.getByTestId('alerts-page')).toBeVisible();
  await expect(page.getByTestId('alert-keywords')).toBeVisible();
  await expect(page.getByTestId('alert-min-area')).toBeVisible();
  await expect(page.getByTestId('alert-max-area')).toBeVisible();
  await expect(page.getByTestId('alert-min-rooms')).toBeVisible();
  await expect(page.getByTestId('alert-max-rooms')).toBeVisible();
  await expect(page.getByTestId('alert-max-price')).toBeVisible();
  await expect(page.getByTestId('alert-email')).toBeVisible();
  await expect(page.getByTestId('alert-chatid')).toBeVisible();
  await expect(page.getByTestId('alert-submit')).toBeVisible();
});

test('defaults to all builder-direct MyGEWO rentals', async ({ page }) => {
  let posted: Record<string, unknown> | null = null;
  await page.route(ALERT_API, async (route) => {
    if (route.request().method() === 'POST') {
      posted = route.request().postDataJSON() as Record<string, unknown>;
      return route.fulfill({
        status: 201, contentType: 'application/json',
        body: JSON.stringify({ ok: true, message: 'Alert created.' }),
      });
    }
    return route.fulfill({
      status: 200, contentType: 'application/json',
      body: JSON.stringify({ items: [] }),
    });
  });

  await page.goto('/alerts');
  await expect(page.getByTestId('alert-private-only')).not.toBeChecked();
  await expect(page.getByTestId('alert-keywords')).toHaveValue('');
  await page.getByTestId('alert-chatid').fill('-100123456');
  await page.getByTestId('alert-submit').click();

  await expect(page.getByTestId('alert-status')).toBeVisible();
  expect(posted).toEqual(expect.objectContaining({
    kind: 'mygewo',
    keywords: [],
  }));
});

test('co-op feed links preserve the chosen district and source', async ({ page }) => {
  await page.goto('/alerts?feed=private&district=1020');
  await expect(page.getByLabel('District')).toHaveValue('1020');
  await expect(page.getByTestId('alert-keywords')).toHaveValue('');
  await expect(page.getByTestId('alert-private-only')).toBeChecked();
});

test('submitting with no channel surfaces an error instead of failing silently',
  async ({ page }) => {
    await page.goto('/alerts');
    await page.getByTestId('alert-keywords').fill('1100');
    await page.getByTestId('alert-submit').click();
    await expect(page.getByTestId('alert-status')).toHaveText('Valid email or Telegram chat id required');
  });

test('an invalid telegram chat id is rejected, not stored', async ({ page }) => {
  await page.goto('/alerts');
  await page.getByTestId('alert-chatid').fill('@notanid');
  await page.getByTestId('alert-submit').click();
  await expect(page.getByTestId('alert-status')).toHaveText('Invalid Telegram chat id');
});

test('keywords are sent as an array and blank filters stay undefined',
  async ({ page }) => {
    let posted: unknown = null;
    await page.route(ALERT_API, async (route) => {
      if (route.request().method() === 'POST') {
        posted = route.request().postDataJSON();
        return route.fulfill({
          status: 201, contentType: 'application/json',
          body: JSON.stringify({ ok: true, message: 'Alert created.' }),
        });
      }
      return route.fulfill({
        status: 200, contentType: 'application/json',
        body: JSON.stringify({ items: [] }),
      });
    });

    await page.goto('/alerts');
    await page.getByTestId('alert-keywords').fill('Ablöse, Nachmieter , ');
    await page.getByTestId('alert-min-area').fill('60');
    await page.getByTestId('alert-max-price').fill('900');
    await page.getByTestId('alert-max-contribution').fill('0');
    await page.getByTestId('alert-chatid').fill('-100123456');
    await page.getByText('Private transfers', { exact: true }).click();
    await page.getByTestId('alert-submit').click();

    await expect(page.getByTestId('alert-status')).toBeVisible();
    const body = posted as {
      kind: string;
      keywords: string[];
      filters: Record<string, number | undefined>;
    };
    expect(body).not.toBeNull();
    // Trailing empties dropped, not sent as blank strings.
    expect(body.keywords).toEqual(['Ablöse', 'Nachmieter']);
    // Explicitly selecting private-only sends the alert to the rubric-gated
    // feed rather than the all-MyGEWO default.
    expect(body.kind).toBe('coop_private');
    expect(body.filters.min_area).toBe(60);
    expect(body.filters.max_price).toBe(900);
    expect(body.filters.max_contribution).toBe(0);
    // An untouched field must stay undefined — 0 would match nothing.
    expect(body.filters.max_area).toBeUndefined();
  });

test('a stored alert lists all of its keys and its filters', async ({ page }) => {
  await page.route(ALERT_API, (route) =>
    route.fulfill({
      status: 200, contentType: 'application/json',
      body: JSON.stringify({ items: [STORED] }),
    }));
  await page.goto('/alerts');
  const item = page.getByTestId('alert-item').first();
  await expect(item).toContainText('Ablöse');
  await expect(item).toContainText('Nachmieter');
  await expect(item).toContainText('60');
  await expect(item).toContainText('900');
  await expect(page.getByTestId('alert-test').first()).toBeVisible();
  await expect(page.getByTestId('alert-delete').first()).toBeVisible();
});

test('an email-only stored alert can test its email notification', async ({ page }) => {
  await page.route('**/api/saved-searches/alert/test', (route) =>
    route.fulfill({
      status: 200, contentType: 'application/json',
      body: JSON.stringify({ ok: true, channels: ['email'] }),
    }));
  await page.route(ALERT_API, (route) =>
    route.fulfill({
      status: 200, contentType: 'application/json',
      body: JSON.stringify({ items: [EMAIL_ONLY_STORED] }),
    }));

  await page.goto('/alerts');
  await page.getByTestId('alert-test').first().click();
  await expect(page.getByTestId('alert-status')).toContainText('email');
});

test('a Telegram alert warns when email confirmation is pending', async ({ page }) => {
  await page.route('**/api/saved-searches/alert/test', (route) =>
    route.fulfill({
      status: 200, contentType: 'application/json',
      body: JSON.stringify({
        ok: true,
        channels: ['telegram'],
        warning: 'Confirm your email before testing email delivery.',
      }),
    }));
  await page.route(ALERT_API, (route) =>
    route.fulfill({
      status: 200, contentType: 'application/json',
      body: JSON.stringify({ items: [TELEGRAM_WITH_UNCONFIRMED_EMAIL_STORED] }),
    }));

  await page.goto('/alerts');
  await page.getByTestId('alert-test').first().click();
  await expect(page.getByTestId('alert-status'))
    .toContainText('Confirm your email before testing email delivery.');
});

test('the test status renders sent and failed channels from a partial response', async ({ page }) => {
  await page.route('**/api/saved-searches/alert/test', (route) =>
    route.fulfill({
      status: 502, contentType: 'application/json',
      body: JSON.stringify({
        error: 'Telegram rejected the message: chat not found',
        sentChannels: ['email'],
        failedChannels: ['telegram'],
        errors: [{ channel: 'telegram', message: 'Telegram rejected the message: chat not found' }],
      }),
    }));
  await page.route(ALERT_API, (route) =>
    route.fulfill({
      status: 200, contentType: 'application/json',
      body: JSON.stringify({ items: [STORED] }),
    }));

  await page.goto('/alerts');
  await page.getByTestId('alert-test').first().click();
  await expect(page.getByTestId('alert-status')).toContainText('email');
  await expect(page.getByTestId('alert-status')).toContainText('telegram');
  await expect(page.getByTestId('alert-status')).toContainText('chat not found');
});

test('delete calls the API with the alert id', async ({ page }) => {
  let deletedUrl: string | null = null;
  await page.route(ALERT_API + '*', (route) => {
    if (route.request().method() === 'DELETE') {
      deletedUrl = route.request().url();
      return route.fulfill({
        status: 200, contentType: 'application/json',
        body: JSON.stringify({ ok: true }),
      });
    }
    return route.fulfill({
      status: 200, contentType: 'application/json',
      body: JSON.stringify({ items: [STORED] }),
    });
  });
  await page.goto('/alerts');
  await page.getByTestId('alert-delete').first().click();
  await expect.poll(() => deletedUrl).toContain(STORED._id);
});

test('the test button surfaces Telegram\'s own reason rather than a generic failure',
  async ({ page }) => {
    await page.route('**/api/saved-searches/alert/test', (route) =>
      route.fulfill({
        status: 502, contentType: 'application/json',
        body: JSON.stringify({
          error: 'Telegram lehnte die Nachricht ab: chat not found',
        }),
      }));
    await page.route(ALERT_API, (route) =>
      route.fulfill({
        status: 200, contentType: 'application/json',
        body: JSON.stringify({ items: [STORED] }),
      }));
    await page.goto('/alerts');
    await page.getByTestId('alert-test').first().click();
    await expect(page.getByTestId('alert-status')).toContainText('chat not found');
  });

test('the empty state shows when there are no alerts', async ({ page }) => {
  await page.route(ALERT_API, (route) =>
    route.fulfill({
      status: 200, contentType: 'application/json',
      body: JSON.stringify({ items: [] }),
    }));
  await page.goto('/alerts');
  await expect(page.getByTestId('alerts-empty')).toBeVisible();
});

test('entitlement failure shows retry without exposing the create form', async ({ page }) => {
  await page.route(ALERT_API, route => route.fulfill({ status: 503, json: {} }));
  await page.goto('/alerts');
  await expect(page.locator('main').getByRole('alert')).toContainText('Could not load');
  await expect(page.getByTestId('alert-form')).toHaveCount(0);
  await page.unroute(ALERT_API);
  await page.getByRole('button', { name: 'Try again' }).click();
  await expect(page.getByTestId('alerts-page')).toBeVisible();
});

test('a membership that ends before the first load locks the page after one check', async ({ page }) => {
  let checks = 0;
  await page.route(ALERT_API, route => {
    checks++;
    return route.fulfill({ status: 402, json: { error: 'Pro required' } });
  });
  await page.route('**/api/me', route => { checks++; return route.continue(); });
  await page.goto('/alerts');
  await expect(page.getByTestId('alerts-locked')).toBeVisible();
  await expect(page.getByTestId('alert-form')).toHaveCount(0);
  expect(checks).toBe(1);
});

test('the alerts page logs no console errors', async ({ page }) => {
  const errors: string[] = [];
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  await page.goto('/alerts');
  await expect(page.getByTestId('alerts-page')).toBeVisible();
  expect(errors).toEqual([]);
});

/** /alerts and /coop/private shipped without a link in the global nav, so the
 * only way to reach them was typing the URL. The private feed no longer has its
 * own header entry — it lives one click deeper, under the single Co-op tab — so
 * assert that path end to end rather than just the header link. */
test('global nav reaches the alerts page and the private rubric', async ({ page }) => {
  await page.goto('/dashboard');
  const nav = page.locator('body > header');

  await expect(nav.getByRole('link', { name: 'Pro alerts and MCP' })).toBeVisible();
  await expect(nav.getByRole('link', { name: 'Co-op' })).toBeVisible();
  // The old second co-op entry must be gone, or the tabs were not consolidated.
  await expect(nav.getByRole('link', { name: 'Ablöse' })).toHaveCount(0);

  await nav.getByRole('link', { name: 'Pro alerts and MCP' }).click();
  await page.getByRole('link', { name: 'My alerts' }).click();
  await expect(page).toHaveURL(/\/alerts$/);
  await expect(page.getByTestId('alerts-page')).toBeVisible();

  await page.goto('/dashboard');
  await nav.getByRole('link', { name: 'Co-op' }).click();
  await expect(page).toHaveURL(/\/coop$/);
  await page.getByTestId('coop-tab-private').click();
  await expect(page).toHaveURL(/\/coop\/private$/);
  await expect(page.getByTestId('coop-private-page')).toBeVisible();
});
