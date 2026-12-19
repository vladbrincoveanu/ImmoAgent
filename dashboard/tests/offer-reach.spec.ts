import { expect, test } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { MongoClient } from 'mongodb';
import { offerReport, recordOffer } from '../lib/mcp/offer-reach';

const uri = process.env.MONGODB_URI || 'mongodb://localhost:27017/immo';
const endpoint = '/api/beta/view';

test.beforeEach(({ baseURL }) => {
  test.skip(!baseURL?.includes('localhost') || !/^mongodb:\/\/(localhost|127\.0\.0\.1)[:/]/.test(uri));
});

test('only sustained price visibility counts, and a click survives a tracking failure', async ({ page }) => {
  const events: unknown[] = [];
  await page.route('**' + endpoint, route => {
    events.push(route.request().postDataJSON());
    return route.abort();
  });
  await page.route('**/api/upgrade', route => route.fulfill({ json: { ok: true } }));
  await page.setViewportSize({ width: 390, height: 330 });
  await page.goto('/de?utm_source=Wien&dest_name=private');
  const price = page.locator('.beta-rate strong');
  await expect(price).not.toBeInViewport();
  await price.scrollIntoViewIfNeeded();
  await expect(price).toBeInViewport({ ratio: 0.5 });
  await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }));
  await expect(price).not.toBeInViewport();
  // Wait past the visibility threshold to detect a stale timer after scrolling away.
  await page.waitForTimeout(1100);
  expect(events).toHaveLength(0);
  await price.scrollIntoViewIfNeeded();
  const view = { action: 'waitlist', event: 'view', source: 'wien' };
  await expect.poll(() => events).toEqual([view]);
  await page.getByLabel('E-Mail-Adresse', { exact: true }).fill('test@example.org');
  await page.getByRole('button', { name: 'Zur Warteliste' }).click();
  await expect(page.getByRole('status')).toContainText('kein Abo');
  expect(events).toEqual([view, { ...view, event: 'click' }]);
});

test('Explore Pro reports the alert offer separately and still navigates', async ({ page }) => {
  const events: string[] = [];
  await page.route('**' + endpoint, route => {
    const { action, event } = route.request().postDataJSON();
    if (action === 'explore') events.push(event);
    return route.fulfill({ status: 204 });
  });
  await page.goto('/alerts');
  await page.getByRole('link', { name: 'Explore Pro', exact: true }).click();
  await expect(page).toHaveURL(/\/mcp#access$/);
  await expect.poll(() => events.sort()).toEqual(['click', 'view']);
});

test('deduplicates concurrent actions, changes visitor key at Vienna midnight and retains only daily totals', async () => {
  const client = await MongoClient.connect(uri);
  const db = client.db('offer_test_' + randomUUID().replace(/-/g, ''));
  const first = new Date('2099-06-05T21:59:59Z');
  const next = new Date('2099-06-05T22:00:00Z');
  const view = { source: 'example', action: 'subscribe', event: 'view' } as const;
  const visitor = '192.0.2.1', agent = 'browser-fixture';
  try {
    await recordOffer(db, visitor, agent, { ...view, event: 'click' }, first);
    await Promise.all([
      recordOffer(db, visitor, agent, view, first),
      recordOffer(db, visitor, agent, { ...view, event: 'click' }, first),
      recordOffer(db, visitor, agent, { ...view, action: 'explore', event: 'click' }, first),
      recordOffer(db, '192.0.2.2', agent, view, first),
    ]);
    await recordOffer(db, visitor, agent, view, next);
    const [today, week] = await offerReport(db, next);
    expect(today.rows[0]).toEqual({ action: 'all', viewers: 1, clickers: 0 });
    expect(week.rows).toEqual([
      { action: 'all', viewers: 3, clickers: 1 },
      { action: 'subscribe', viewers: 3, clickers: 1 },
      { action: 'explore', viewers: 1, clickers: 1 },
      { action: 'waitlist', viewers: 0, clickers: 0 },
    ]);
    const markers = await db.collection('mcp_limits').find().toArray();
    expect(markers.filter(m => m.key)).toHaveLength(2);
    expect(markers.every(m => m.expires instanceof Date)).toBe(true);
    expect(JSON.stringify(markers)).not.toMatch(/192\.0\.2\.|browser-fixture/);
    const totals = await db.collection('mcp_offer_days').find().toArray();
    expect(totals).toHaveLength(2);
    expect(JSON.stringify(totals)).not.toMatch(/192\.0\.2\.|browser-fixture|example|[a-f0-9]{64}/);
    expect((await offerReport(db, new Date('2099-06-13')))[1].rows[0].viewers).toBe(0);
  } finally {
    await db.dropDatabase();
    await client.close();
  }
});
