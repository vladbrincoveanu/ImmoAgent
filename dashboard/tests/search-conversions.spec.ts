import { expect, test } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { MongoClient, ObjectId } from 'mongodb';
import { NextRequest } from 'next/server';
import type Stripe from 'stripe';
import { hash, nonce, reserve, seats } from '../lib/mcp/access';
import { syncSubscription } from '../lib/mcp/billing';
import { conversionReport, recordConversion } from '../lib/search-conversions';

const uri = process.env.MONGODB_URI || 'mongodb://localhost:27017/immo';
const endpoint = '/api/search-visit';

test.beforeEach(({ baseURL }) => {
  test.skip(!baseURL?.includes('localhost') || !/^mongodb:\/\/(localhost|127\.0\.0\.1)[:/]/.test(uri));
});

test('rejects forged payments, private paths and cross-site visits', async ({ request, baseURL }) => {
  const post = (body: object, origin = baseURL!) => request.post(endpoint, { headers: { origin }, data: body });
  const entry = { event: 'visit', pageKey: randomUUID(), channel: 'google', path: '/coop/vienna' };
  expect((await post(entry, 'https://other.invalid')).status()).toBe(403);
  for (const fields of [{ event: 'paid' }, { event: 'checkout' }, { path: '/account' },
    { path: '/coop?rent=900' }, { channel: 'example.com' }, { source: 'a.b' }, { query: 'private' }]) {
    expect((await post({ ...entry, ...fields })).status()).toBe(400);
  }
});

test('keeps the original search across pages, counts each action once and verifies payment', async () => {
  const client = await MongoClient.connect(uri);
  const db = client.db('conversion_test_' + randomUUID().replace(/-/g, ''));
  const original = process.env;
  process.env = { ...original, MONGODB_URI: uri, STRIPE_PRICE_ID: 'price_local' };
  const req = new NextRequest('http://localhost' + endpoint, { headers: { 'user-agent': 'fixture-browser' } });
  const start = new Date();
  const entry = { event: 'visit', pageKey: randomUUID(), path: '/coop/vienna/1220', channel: 'google' } as const;
  const click = { event: 'provider', pageKey: entry.pageKey } as const;
  const visit = (action: Parameters<typeof recordConversion>[2], now = start, source = '') => recordConversion(db, req, action, { now, source });
  try {
    await visit(entry, start, 'reddit_1221');
    await Promise.all([visit(click), visit(click), visit({ event: 'waitlist' }),
      visit({ event: 'visit', pageKey: randomUUID(), path: '/de', channel: 'campaign' }, start, 'x_1221')]);
    // Only the link that started the visit gets the credit.
    expect(await db.collection('mcp_funnel').find().toArray()).toEqual([{ _id: 'reddit_1221', visits: 1 }]);
    const seat = (await reserve(db, 'direct', nonce()))!;
    const reservation = seat.reservation;
    await visit({ event: 'checkout', reservation });
    await visit({ event: 'checkout', reservation: nonce() });
    const row = { path: entry.path, channel: 'google', daysAgo: 0, visits: 1, provider: 1, waitlist: 1, checkout: 1, paid: 0 };
    expect(await conversionReport(db, start)).toEqual([row]);

    // Simulate Stripe's current subscription read. Key delivery is already complete.
    await seats(db).updateOne({ reservation }, { $set: { key_hash: hash(nonce()), key_mail: { status: 'sent', sent_at: start } } });
    const end = Math.floor(start.getTime() / 1000) + 3600;
    const invoice = { status: 'paid', currency: 'eur', amount_paid: 0, billing_reason: 'subscription_create',
      lines: { data: [{ amount: 1900, period: { end } }] } };
    const stripe = { subscriptions: { retrieve: async () => ({
      status: 'active', metadata: { immo_reservation: reservation }, customer: 'cus_local', latest_invoice: invoice,
      items: { data: [{ quantity: 1, current_period_end: end, price: { id: 'price_local', currency: 'eur', unit_amount: 1900,
        recurring: { interval: 'month', interval_count: 1, usage_type: 'licensed' } } }] },
    }) } } as unknown as Stripe;
    const sync = () => syncSubscription(db, stripe, 'sub_local');
    await sync();
    invoice.amount_paid = 1900;
    invoice.billing_reason = 'subscription_cycle';
    await sync();
    expect(await conversionReport(db, start)).toEqual([row]);
    invoice.billing_reason = 'subscription_create';
    await Promise.all([sync(), sync()]);
    expect(await conversionReport(db, start)).toEqual([{ ...row, paid: 1 }]);
    const later = new Date(start.getTime() + 31 * 60_000);
    await visit(click, later);
    await visit({ ...entry, pageKey: randomUUID(), path: '/de', channel: 'bing' }, later);
    await visit(click, later);
    await visit({ event: 'waitlist' }, later);
    const fresh = await conversionReport(db, later);
    expect(fresh).toHaveLength(2);
    expect(fresh).toContainEqual(expect.objectContaining({ path: '/de', channel: 'bing', visits: 1, provider: 0, waitlist: 1 }));
    for (const midnight of ['2099-06-05T22:00:00Z', '2099-12-05T23:00:00Z']) {
      const end = new Date(midnight);
      await visit(entry, new Date(end.getTime() - 1000));
      expect(await db.collection('mcp_limits').countDocuments({ expires: end })).toBe(2);
    }
    const markers = await db.collection('mcp_limits').find().toArray();
    expect(markers.every(m => m.expires instanceof Date)).toBe(true);
    expect(JSON.stringify(markers)).not.toContain(reservation);
    expect(JSON.stringify(markers)).not.toContain(entry.pageKey);
    const totals = await db.collection('search_days').find().toArray();
    expect(JSON.stringify(totals)).not.toMatch(/localhost|fixture-browser|sub_local|cus_local|[a-f0-9]{64}/);
  } finally {
    process.env = original;
    await db.dropDatabase();
    await client.close();
  }
});

test('a campaign keeps its first landing and counts visits with provider clicks once', async ({ page, baseURL }) => {
  const client = await MongoClient.connect(uri);
  const db = client.db('immo');
  const token = nonce();
  const id = new ObjectId();
  const headers = { origin: baseURL!, 'user-agent': 'campaign-' + id };
  const post = (data: object) => page.request.post(endpoint, { headers, data });
  const first = { event: 'visit', pageKey: randomUUID(), channel: 'campaign', path: '/de/preissenkungen', source: 'x_kauf_01' };
  const details = { ...first, pageKey: randomUUID(), path: '/dashboard/listings/[sale]', source: 'ig_miete_01' };
  try {
    const before = (await conversionReport(db)).find(d => d.daysAgo === 0 && d.path === first.path && d.placement === first.source);
    expect((await post(first)).status()).toBe(204);
    expect((await post(details)).status()).toBe(204);
    for (let i = 0; i < 2; i++) expect((await post({ event: 'provider', pageKey: details.pageKey })).status()).toBe(204);
    await db.collection('web_accounts').insertOne({ _id: id, name: 'Local tester', email: id + '@example.org', admin: true,
      sessions: [{ digest: hash(token), expires: new Date(Date.now() + 120000) }] });
    await page.context().addCookies([{ name: 'immo_session', value: token, url: baseURL! }]);
    await page.goto('/admin/demand');
    await page.getByLabel('Traffic source').selectOption('campaign');
    await page.getByLabel('Visit period').selectOption({ label: 'Today' });
    const table = page.getByRole('table', { name: 'Campaign links' });
    const row = table.getByRole('row').filter({ hasText: first.source });
    const visits = (before?.visits ?? 0) + 1;
    const clicks = (before?.provider ?? 0) + 1;
    await expect(row.getByRole('cell')).toHaveText(['Buyers', String(visits), String(clicks), (100 * clicks / visits).toFixed(1) + '%']);
    await page.getByLabel('Landing language').selectOption('EN');
    await expect(row).toHaveCount(0);
  } finally {
    await db.collection('web_accounts').deleteOne({ _id: id });
    await client.close();
  }
});

test('a German Google landing and real outbound click appear in the private report', async ({ browser, baseURL }) => {
  const client = await MongoClient.connect(uri);
  const db = client.db('immo');
  const id = new ObjectId();
  const token = nonce();
  const email = id + '@example.org';
  const context = await browser.newContext({ userAgent: 'conversion-test-' + id, baseURL });
  const page = await context.newPage();
  const path = '/de/genossenschaftswohnungen/1220-wien';
  const accounts = db.collection('web_accounts');
  const url = 'https://provider.invalid/' + id;
  try {
    await db.collection('listings').insertOne({ _id: id, url, title: 'Wohnung', bezirk: '1220', rooms: 2, area_m2: 60,
      is_genossenschaft: true, buyable: false, processed_at: Date.now() / 1000, price_total: 798, own_funds: 2300 });
    const initial = (await conversionReport(db)).find(d => d.daysAgo === 0 && d.path === path && d.channel === 'google');
    const event = () => page.waitForResponse(r => r.url().endsWith(endpoint));
    const first = event();
    await page.goto(path + '?budget=private', { referer: 'https://www.google.at/' });
    const landing = await first;
    expect(landing.status()).toBe(204);
    expect(await landing.request().headerValue('referer')).toBeNull();
    expect(landing.request().postDataJSON()).toEqual({ event: 'visit', pageKey: expect.any(String), path, channel: 'google', source: 'google' });
    const next = event();
    await page.locator('main a[href="/dashboard/listings/' + id + '"]').first().click();
    const detail = (await next).request().postDataJSON();
    expect(detail).toEqual({ event: 'visit', pageKey: expect.any(String), path: '/dashboard/listings/[rental]', channel: 'unknown', source: 'direct' });
    await context.route(url, route => route.fulfill({ body: 'Local provider fixture' }));
    const click = event();
    await page.locator('a[data-provider][href="' + url + '"]').first().click();
    expect((await click).status()).toBe(204);
    expect((await click).request().postDataJSON()).toEqual({ event: 'provider', pageKey: detail.pageKey });
    expect((await page.request.get('/api/admin/demand')).status()).toBe(401);
    for (let i = 0; i < 2; i++) {
      expect((await page.request.post('/api/upgrade', { data: { email } })).status()).toBe(200);
    }
    await accounts.insertOne({ _id: id, name: 'Local tester', email, admin: true, sessions: [{ digest: hash(token), expires: new Date(Date.now() + 120000) }] });
    await context.addCookies([{ name: 'immo_session', value: token, url: baseURL! }]);
    await page.goto('/admin/demand');
    await page.getByLabel('Visit period').selectOption({ label: 'Today' });
    await page.getByLabel('Traffic source').selectOption({ label: 'Google' });
    await page.getByLabel('Landing language').selectOption('DE');
    const row = page.getByRole('row').filter({ hasText: path });
    await expect(row.locator('td').first()).toHaveText(String((initial?.visits ?? 0) + 1));
    await expect(row.locator('td').nth(1)).toHaveText(new RegExp('^' + ((initial?.provider ?? 0) + 1) + '[0-9.]+%$'));
    await expect(row.locator('td').nth(2)).toHaveText(String((initial?.waitlist ?? 0) + 1));
    await page.getByLabel('Landing language').selectOption('EN');
    await expect(row).toHaveCount(0);
  } finally {
    await accounts.deleteOne({ _id: id });
    await db.collection('upgrade_requests').deleteOne({ email });
    await db.collection('listings').deleteOne({ _id: id });
    await client.close();
    await context.close();
  }
});
