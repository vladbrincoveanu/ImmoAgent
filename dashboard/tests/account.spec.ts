import { test, expect } from '@playwright/test';
import { MongoClient } from 'mongodb';
import { createHash, randomBytes } from 'node:crypto';

const uri = process.env.MONGODB_URI || 'mongodb://localhost:27017/immo';
const random = () => randomBytes(32).toString('base64url');
const digest = (token: string) => createHash('sha256').update(token).digest('hex');
const searches = '/api/saved-searches';

test('only an active account session can read, add or delete its searches', async ({ browser, page, baseURL }) => {
  test.skip(!baseURL?.includes('localhost') || !/^mongodb:\/\/(localhost|127\.0\.0\.1)[:/]/.test(uri));
  const client = await MongoClient.connect(uri);
  const db = client.db('immo');
  const accounts = db.collection<{ _id: string }>('web_accounts');
  const id = 'acct_' + digest(random());
  const token = random();
  const expired = random();
  const guest = 'u_' + randomBytes(12).toString('hex');
  const other = await browser.newContext({ baseURL });
  const now = new Date();
  try {
    await db.collection('web_accounts').insertOne({
      _id: id as never, name: 'Anna Test', email: 'anna@example.org', created_at: now, last_sign_in: now,
      sessions: [{ digest: digest(token), expires: new Date(Date.now() + 300000) },
        { digest: digest(expired), expires: new Date(0) }],
    });
    await page.context().addCookies([{ name: 'immo_user', value: guest, url: baseURL! }]);
    expect((await page.request.post(searches, { data: { name: 'This browser' } })).status()).toBe(201);
    await db.collection('saved_searches').updateOne({ user_id: guest }, {
      $set: { params: { token: 'private', utm_source: 'campaign', district: '1030' } },
    });
    await page.context().addCookies([{ name: 'immo_session', value: token, url: baseURL! }]);
    expect((await page.request.post(searches, { data: {}, headers: { 'X-Immo-Profile': 'guest' } })).status()).toBe(409);
    const save = await page.request.post(searches, { data: { name: 'My Vienna', params: { district: '1020' } } });
    expect(save.status()).toBe(201);
    const searchId = (await save.json())._id;
    const list = await page.request.get(searches);
    expect(list.headers()['cache-control']).toContain('no-store');
    expect((await list.json()).items).toMatchObject([{ name: 'My Vienna' }]);
    expect(await (await page.request.get('/api/me')).json()).toMatchObject({ is_pro: false, saved_search_count: 1 });
    expect((await page.request.get('/api/saved-searches/alert')).status()).toBe(402);
    await other.addCookies([{ name: 'immo_user', value: id, url: baseURL! }, { name: 'immo_session', value: expired, url: baseURL! }]);
    expect((await (await other.request.get(searches)).json()).items).toEqual([]);
    expect((await (await other.request.delete(searches + '?id=' + searchId)).json()).deleted).toBe(0);
    expect((await page.request.post(searches, { headers: { Origin: 'https://other.invalid' }, data: {} })).status()).toBe(403);
    await page.goto('/account');
    await expect(page.getByText('anna@example.org')).toBeVisible();
    await expect(page.getByRole('link', { name: 'My Vienna' })).toHaveAttribute('href', '/dashboard?district=1020');
    await page.getByRole('button', { name: 'Move 1 search to my account' }).click();
    await expect(page.getByRole('link', { name: 'This browser' })).toHaveAttribute('href', '/dashboard?district=1030');
    expect((await db.collection('saved_searches').findOne({ user_id: id, name: 'This browser' }))?.params).toEqual({ district: '1030' });
    await page.getByLabel('Display name').fill('Anna K.');
    await page.getByRole('button', { name: 'Save name' }).click();
    await expect(page.getByLabel('Display name')).toHaveValue('Anna K.');
    const tab = await page.context().newPage();
    await tab.goto('/dashboard');
    await expect(tab.getByTestId('saved-searches-toggle')).toHaveText('2');
    await page.getByRole('button', { name: 'Sign out', exact: true }).click();
    await expect(page.getByText('anna@example.org')).toHaveCount(0);
    await tab.bringToFront();
    await tab.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    await expect(tab.getByTestId('saved-searches-toggle')).toHaveCount(0);
    expect((await tab.request.post(searches, { data: {}, headers: { 'X-Immo-Profile': digest('form/' + token) } })).status()).toBe(409);
    await other.addCookies([{ name: 'immo_session', value: token, url: baseURL! }]);
    expect((await (await other.request.get(searches)).json()).items).toEqual([]);
  } finally {
    await accounts.deleteOne({ _id: id });
    await db.collection('saved_searches').deleteMany({ user_id: { $in: [guest, id] } });
    await other.close();
    await client.close();
  }
});

test('listing history is opt-in, exportable and erased on withdrawal or deletion', async ({ page, baseURL }) => {
  test.skip(!baseURL?.includes('localhost') || !/^mongodb:\/\/(localhost|127\.0\.0\.1)[:/]/.test(uri));
  const client = await MongoClient.connect(uri);
  const db = client.db('immo');
  const id = 'acct_' + digest(random());
  const token = random();
  const accounts = db.collection<{ _id: string; recent?: unknown[] }>('web_accounts');
  const date = new Date();
  const headers = { origin: baseURL!, 'X-Immo-Profile': digest('form/' + token) };
  const title = 'Flat by the park';
  const listing = await db.collection('listings').insertOne({
    title, url: 'https://fixture.invalid/' + random(), area_m2: 53, price_total: 252000,
    source_enum: 'willhaben', bezirk: '1010', processed_at: Date.now() / 1000,
  });
  const path = '/dashboard/listings/' + listing.insertedId;
  const visit = () => page.request.post('/api/account/history', { data: { id: String(listing.insertedId) }, headers });
  const history = async () => (await accounts.findOne({ _id: id }))?.recent ?? [];
  try {
    await db.collection('web_accounts').insertOne({
      _id: id as never, name: 'Alex', email: 'alex@example.org', created_at: date, last_sign_in: date,
      sessions: [{ digest: digest(token), expires: new Date(Date.now() + 300000) }],
    });
    await page.context().addCookies([{ name: 'immo_session', value: token, url: baseURL! }]);
    await page.goto(path);
    await expect(page.getByRole('heading', { name: title })).toBeVisible();
    await visit();
    expect(await history()).toEqual([]);
    await page.getByRole('link', { name: 'My profile' }).click();
    await page.getByRole('button', { name: 'Turn on history' }).click();
    await expect(page.getByRole('button', { name: 'Turn off history' })).toBeVisible();
    // A visit started in another session must never be replayed against this profile.
    await page.route('**/api/account/history', route => route.continue({
      headers: { ...route.request().headers(), 'x-immo-profile': digest(random()) },
    }), { times: 1 });
    const stale = page.waitForResponse(response => response.url().endsWith('/api/account/history'));
    await page.goto(path);
    expect((await stale).status()).toBe(409);
    await expect(page.getByRole('status').filter({ hasText: 'Your session changed' })).toBeVisible();
    expect(await history()).toEqual([]);
    await page.goto(path);
    await expect.poll(history).toHaveLength(1);
    await visit();
    expect(await history()).toHaveLength(1);
    const card = { _id: String(listing.insertedId), title, bezirk: '1010', price_total: 252000, area_m2: 53,
      source_enum: 'willhaben', image_url: '/vienna-small.webp', rooms: 2, score: 85,
      coordinates: { lat: 48.21, lon: 16.37 }, coordinate_source: 'street' };
    for (const endpoint of ['top', 'map']) {
      await page.route('**/api/listings/' + endpoint + '**', route =>
        route.fulfill({ json: { listings: [card], total: 1, nextOffset: null } }));
      await page.goto(endpoint === 'map' ? '/dashboard/map?sort=score_desc' : '/dashboard?sort=score_desc');
      const recorded = page.waitForResponse(response => response.url().endsWith('/api/account/history'));
      if (endpoint === 'map') {
        await page.getByTestId('slim-listing-card').click();
        await page.getByTestId('view-listing-cta').click();
      } else await page.getByText(title).click();
      await expect(page.getByRole('dialog', { name: 'Property details' })).toBeVisible();
      expect((await recorded).status()).toBe(204);
      expect(await history()).toMatchObject([{ id: String(listing.insertedId) }]);
    }
    await page.setViewportSize({ width: 375, height: 812 });
    await page.goto('/account');
    await expect(page.getByRole('link', { name: title })).toHaveAttribute('href', path);
    const download = page.waitForEvent('download');
    await page.getByRole('button', { name: /Download profile/ }).click();
    const profile = await download;
    expect(profile.suggestedFilename()).toBe('immo-wien.json');
    const exported = JSON.parse((await import('node:fs')).readFileSync(await profile.path(), 'utf8'));
    expect(exported).toMatchObject({ name: 'Alex', recent: [{ id: String(listing.insertedId) }] });
    expect(JSON.stringify(exported)).not.toContain(digest(token));
    await page.getByRole('button', { name: 'Clear history' }).click();
    await expect(page.getByRole('link', { name: title })).toHaveCount(0);
    await visit();
    await page.getByRole('button', { name: 'Turn off history' }).click();
    await expect(page.getByRole('button', { name: 'Turn on history' })).toBeVisible();
    await visit();
    expect(await history()).toEqual([]);
    await page.request.post(searches, { data: { name: 'Temporary' } });
    await page.locator('summary').filter({ hasText: 'Delete account' }).click();
    await page.getByLabel('Type DELETE').fill('DELETE');
    await page.getByRole('button', { name: 'Delete account' }).click();
    await expect(page.getByText('alex@example.org')).toHaveCount(0);
    expect(await accounts.findOne({ _id: id })).toBeNull();
    expect(await db.collection('saved_searches').countDocuments({ user_id: id })).toBe(0);
  } finally {
    await accounts.deleteOne({ _id: id });
    await db.collection('listings').deleteOne({ _id: listing.insertedId });
    await db.collection('saved_searches').deleteMany({ user_id: id });
    await client.close();
  }
});

test('Recently viewed follows transfer availability across title edits and keeps the last link opened', async ({ page, baseURL }) => {
  test.skip(!baseURL?.includes('localhost') || !/^mongodb:\/\/(localhost|127\.0\.0\.1)[:/]/.test(uri));
  const client = await MongoClient.connect(uri);
  const db = client.db('immo');
  const accounts = db.collection<{ _id: string; recent?: { id: string }[] }>('web_accounts');
  const id = 'acct_' + digest(random()), token = random(), now = new Date();
  const base = 'https://www.willhaben.at/iad/immobilien/d/mietwohnungen/wien/wien-1100-favoriten/';
  const ad = { run: id, bezirk: '1100', area_m2: 60, rooms: 2, monthly_rent_eur: 840,
    coop_kind: 'private_transfer', is_genossenschaft: true, processed_at: now };
  const path = (key: string) => '/dashboard/listings/' + key;
  const history = async () => (await accounts.findOne({ _id: id }))?.recent?.map(v => v.id);
  try {
    const { insertedIds } = await db.collection('listings').insertMany([
      { ...ad, title: 'Original transfer', url: base + 'old-12345678/', transfer_status: 'reserved', transfer_checked_at: new Date(0) },
      { ...ad, title: 'Renamed transfer', url: base + 'new-12345678/', transfer_status: 'active', transfer_checked_at: now },
    ]);
    const old = String(insertedIds[0]), current = String(insertedIds[1]);
    await db.collection('web_accounts').insertOne({
      _id: id as never, name: 'Alex', email: 'alex@example.org', created_at: now, last_sign_in: now,
      sessions: [{ digest: digest(token), expires: new Date(Date.now() + 300000) }], history_since: now,
      recent: [{ id: old, viewed_at: now }, { id: current, viewed_at: new Date(now.getTime() - 3600000) }],
    });
    await page.context().addCookies([{ name: 'immo_session', value: token, url: baseURL! }]);
    await page.goto('/account');
    const recent = page.locator('section').filter({ has: page.getByRole('heading', { name: 'Recently viewed' }) });
    await expect(recent.getByRole('link', { name: 'Original transfer' })).toHaveAttribute('href', path(old));
    await expect(recent.locator('li')).toHaveCount(1);

    const listings = db.collection('listings');
    // An expired link must not move this visit back to the time of an older one.
    await listings.updateOne({ _id: insertedIds[0] }, { $set: { transfer_status: 'expired' } });
    await page.reload();
    await expect(recent.locator('time')).toHaveAttribute('datetime', now.toISOString());
    await expect(recent.getByText('Listing no longer available')).toHaveCount(1);

    // Existing visits should stay grouped when a newer check closes the ad.
    await listings.updateOne({ _id: insertedIds[0] }, { $set: { transfer_status: 'active' } });
    await listings.updateOne({ _id: insertedIds[1] }, { $set: { transfer_status: 'reserved' } });
    await page.reload();
    await expect(recent.getByText('Listing no longer available')).toHaveCount(1);
    await expect(recent.getByRole('link')).toHaveCount(0);
    await listings.updateOne({ _id: insertedIds[1] }, { $set: { transfer_status: 'active' } });
    await listings.updateOne({ _id: insertedIds[0] }, { $set: { transfer_status: 'reserved' } });

    for (const key of [current, old]) {
      const recorded = page.waitForResponse(response => response.url().endsWith('/api/account/history'));
      await page.goto(path(key));
      expect((await recorded).status()).toBe(204);
      expect(await history()).toEqual([key]);
    }
  } finally {
    await accounts.deleteOne({ _id: id });
    await db.collection('listings').deleteMany({ run: id });
    await client.close();
  }
});

test('account and legal links work on small screens without sharing data with Google on page load', async ({ page }) => {
  const google: string[] = [];
  page.on('request', request => {
    const { hostname } = new URL(request.url());
    if (hostname === 'google.com' || hostname.endsWith('.google.com')) google.push(request.url());
  });
  await page.setViewportSize({ width: 320, height: 758 });
  const ready = page.waitForResponse(response => response.url().endsWith('/api/account'));
  await page.goto('/', { waitUntil: 'domcontentloaded' });
  await ready;
  await page.getByRole('button', { name: 'Open menu' }).click();
  await page.locator('header a[href="/account"]').click();
  await expect(page.getByRole('heading', { name: 'Saved in this browser' })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
  await page.getByRole('contentinfo').getByRole('link', { name: 'Privacy & cookies' }).click();
  await expect(page.getByRole('heading', { name: 'Privacy & cookies' })).toBeInViewport();
  await page.locator('main').getByRole('link', { name: 'Terms of use' }).click();
  await expect(page.getByRole('heading', { name: 'Terms of use' })).toBeInViewport();
  await page.goto('/de', { waitUntil: 'domcontentloaded' });
  await page.getByRole('link', { name: 'Impressum' }).click();
  await expect(page.getByRole('heading', { name: 'Impressum' })).toBeInViewport();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
  expect(google).toEqual([]);
});
