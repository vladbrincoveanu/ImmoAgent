import { test, expect } from './streamed-page';
import { MongoClient } from 'mongodb';
import { createHash, randomBytes } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { monthOffset } from '../lib/market-history';
import { marketSignIn } from './market-sign-in';

const pageUrl = '/dashboard/taken?district=1010';
const endpoint = '/api/stats/market';
const historyRoutes = [endpoint, '/api/stats/taken', '/api/stats/taken-listings', '/api/stats/timeline',
  '/api/listings/507f1f77bcf86cd799439011/taken-detail'];

test('a seven-day Market key opens only the report and expires on a signed-in device', async ({ page, baseURL }) => {
  const uri = process.env.MONGODB_URI || 'mongodb://localhost:27017/immo';
  test.skip(!/^mongodb:\/\/(localhost|127\.0\.0\.1)[:/]/.test(uri) || !baseURL?.includes('localhost'), 'local only');
  const client = await MongoClient.connect(uri);
  const passes = client.db('immo').collection<{ _id: string; created_at: Date; expires_at: Date; sessions: string[] }>('market_passes');
  const key = execFileSync(process.execPath, ['scripts/market-pass.mjs', '--stdout'],
    { env: { ...process.env, MONGODB_URI: uri }, encoding: 'utf8' }).trim();
  const id = createHash('sha256').update(key).digest('hex');
  const headers = { Authorization: 'Bearer ' + key };
  try {
    const pass = await passes.findOne({ _id: id });
    expect(pass!.expires_at.getTime() - pass!.created_at.getTime()).toBe(7 * 86400000);
    expect((await page.request.post(endpoint, { headers: { ...headers, Origin: 'https://example.org' } })).status()).toBe(403);
    await page.goto(pageUrl);
    await expect(page.locator('[data-moment-mounted]')).toHaveCount(1);
    const input = (await marketSignIn(page)).getByLabel('Market key');
    await input.fill('immo_market_' + randomBytes(32).toString('base64url'));
    await input.press('Enter');
    await expect(page.getByRole('alert').filter({ hasText: /invalid or expired/i })).toBeVisible();
    const signIn = page.waitForRequest(req => req.method() === 'POST' && new URL(req.url()).pathname === endpoint);
    await input.fill(key);
    await input.press('Enter');
    await expect(page).toHaveURL(pageUrl);
    await expect(input).toHaveCount(0);
    const request = await signIn;
    expect(request.postData()).toBeNull();
    expect(request.headers()['content-type']).toBeUndefined();
    await page.reload();
    await expect(input).toHaveCount(0);
    const cookies = await page.context().cookies();
    const session = cookies.find(c => c.name === 'immo_market');
    const report = cookies.find(c => c.name === 'immo_market_report');
    expect(session?.path).toBe('/dashboard/taken');
    expect(report?.path).toBe(endpoint);
    expect(report?.httpOnly).toBe(true);
    const unrelated = await page.context().cookies(['/dashboard', '/api/saved-searches/alert'].map(path => new URL(path, baseURL).href));
    expect(unrelated.some(c => c.name.startsWith('immo_market'))).toBe(false);
    expect(session?.httpOnly).toBe(true);
    expect(session?.value === key).toBe(false);
    // HTTP cookie dates have whole-second precision. The DB owns the exact cutoff.
    expect(Math.abs(session!.expires - pass!.expires_at.getTime() / 1000)).toBeLessThan(2);
    expect(Math.abs(report!.expires - pass!.expires_at.getTime() / 1000)).toBeLessThan(2);
    expect(cookies.some(c => c.name === 'immo_alerts')).toBe(false);
    expect((await page.request.get(endpoint)).status()).toBe(200);
    // A Market pass and a valid member session cannot run the scheduled job.
    expect((await page.request.post(endpoint + '/warm', { headers })).status()).toBe(401);
    for (const path of [...historyRoutes.slice(1), '/api/saved-searches/alert']) {
      expect((await page.request.get(path)).status()).toBe(402);
    }
    for (const action of ['portal', 'rotate', 'alerts']) {
      expect((await page.request.post('/api/beta/account', { headers, data: { action } })).status()).toBe(401);
    }
    expect((await page.request.post('/api/mcp', { headers, data: {} })).status()).toBe(401);
    await page.getByRole('button', { name: 'Sign out' }).click();
    await marketSignIn(page);
    await expect(input).toBeVisible();
    expect((await page.context().cookies()).some(c => c.name.startsWith('immo_market'))).toBe(false);
    await page.context().addCookies([report!]);
    expect((await page.request.get(endpoint)).status()).toBe(402);
    await input.fill(key);
    await input.press('Enter');
    await expect(page).toHaveURL(pageUrl);
    await passes.updateOne({ _id: id }, { $set: { expires_at: new Date(0) } });
    expect((await page.request.get(endpoint)).status()).toBe(402);
    expect((await page.request.post(endpoint, { headers })).status()).toBe(401);
    await page.reload();
    await marketSignIn(page);
    await expect(input).toBeVisible();
  } finally {
    await passes.deleteOne({ _id: id });
    await client.close();
  }
});

test('the district map and sign-in still work without the optional animation', async ({ page }) => {
  await page.route('**/moments/moments.js', route => route.abort());
  await page.goto(pageUrl);
  await expect(page.locator('main svg path')).toHaveCount(23);
  await expect(page.locator('main svg')).toBeVisible();
  await expect(page.getByRole('link', { name: /Stadt Wien/ })).toBeVisible();
  const field = (await marketSignIn(page)).getByLabel('Market key');
  await field.fill('immo_market_invalid');
  await field.press('Enter');
  await expect(page.getByRole('alert').filter({ hasText: /complete Market key/i })).toBeVisible();
});

test('a native form submission cannot put a key into the URL or body before hydration', async ({ browser, baseURL }) => {
  const page = await browser.newPage({ javaScriptEnabled: false, baseURL });
  try {
    await page.goto('/mcp/account');
    for (const name of ['Open market dashboard', 'Manage an existing subscription']) {
      const form = page.getByRole('form', { name });
      const submission = await form.evaluate((form: HTMLFormElement) => {
        form.querySelector('input')!.value = 'synthetic-key';
        return { method: form.method, values: Array.from(new FormData(form).values()) };
      });
      expect(submission).toEqual({ method: 'post', values: [] });
      const sent = page.waitForRequest(request => request.isNavigationRequest());
      await form.getByRole('button').first().click();
      const request = await sent;
      expect(request.method()).toBe('POST');
      expect(request.url() + (request.postData() ?? '')).not.toContain('synthetic-key');
      await page.goto('/mcp/account');
    }
  } finally {
    await page.close();
  }
});

test('the signed-out screen shows the map and Pro links without a key form', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/');
  await page.locator('#site-links').getByRole('link', { name: 'Market' }).click();
  const entry = page.locator('main > section').first();
  await expect(entry.locator('svg path')).toHaveCount(23);
  await expect(page.locator('main input')).toHaveCount(0);
  const box = await entry.boundingBox();
  expect(box!.y + box!.height).toBeCloseTo(900, 0);
  await expect(entry.getByRole('link', { name: /Stadt Wien/ })).toBeInViewport();
  const map = await entry.locator('svg').boundingBox();
  expect(map!.x).toBeCloseTo(1440 / 2 + 12, 0);
  await expect(entry.locator('[data-moment-mounted]')).toHaveCount(1);
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(entry.getByRole('link', { name: /Stadt Wien/ })).toBeInViewport({ ratio: 1 });
  for (const width of [1024, 820, 768, 390, 320]) {
    await page.setViewportSize({ width, height: width < 400 ? 660 : 900 });
    await expect(entry.getByRole('link', { name: 'Already have Pro? Sign in' })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
  }
});

test('a guest or forged device receives no market or historical data', async ({ context, page, baseURL }) => {
  await context.addCookies([{ name: 'immo_alerts', value: 'forged', url: baseURL! }]);
  await page.goto(pageUrl);
  await expect(page.getByRole('link', { name: 'Get Immo-Wien Pro' })).toHaveAttribute('href', '/mcp#access');
  await expect(page.getByRole('heading', { name: 'Monthly trends' })).toHaveCount(0);
  for (const path of historyRoutes) {
    const response = await page.request.get(path + '?reservation=forged');
    expect(response.status()).toBe(402);
    expect(response.headers()['cache-control']).toContain('no-store');
    expect(Object.keys(await response.json())).toEqual(['error']);
  }
});

test('a paid buyer can compare months, sold and offline ads, districts and agencies until expiry', async ({ page }) => {
  const uri = process.env.MONGODB_URI || 'mongodb://localhost:27017/immo';
  test.skip(!/^mongodb:\/\/(localhost|127\.0\.0\.1)[:/]/.test(uri), 'uses local test seats');
  const client = await MongoClient.connect(uri);
  const seats = client.db('immo').collection('mcp_seats');
  const listings = client.db('immo').collection('listings');
  const reservation = randomBytes(32).toString('base64url');
  const key = 'immo_owner_' + randomBytes(32).toString('base64url');
  const current = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Vienna', year: 'numeric', month: '2-digit' }).format();
  const ad = { reservation, title: 'Market fixture', bezirk: '1010', area_m2: 60, price_total: 270000,
    price_at_scrape: 300000, processed_at: Date.now() - 1000, source_enum: 'immo_sn', agency_name: 'Sample agency' };
  const removals = [1, 2, 3].flatMap(delta => Array.from({ length: 5 }, (_, i) => ({
    ...ad, title: 'Historic apartment ' + i, listing_status: 'taken',
    price_at_scrape: i === 0 ? null : 300000 + 6000 * delta,
    price_history: [{ price_total: 300000 + 6000 * delta }, { price_total: 250000 }],
    offline_reason: i === 0 ? 'sold' : 'removed', first_scraped_at: new Date(monthOffset(current, -delta) + '-01T12:00Z'),
    taken_at: new Date(monthOffset(current, -delta) + '-1' + delta + 'T12:00Z'), url_is_valid: false,
  })));
  try {
    await seats.insertOne({ reservation, state: 'active', paid_until: new Date(Date.now() + 180000),
      owner_hash: createHash('sha256').update(key).digest('hex') });
    const fixtures = [...removals, ad, { ...ad, purchase_reserved: true }, { ...ad, is_genossenschaft: true },
      { ...ad, area_m2: 0 }, { ...ad, area_m2: 'bad' }, { ...ad, title: 'Bieterverfahren' }, { ...ad, bezirk: '1230' }];
    await listings.insertMany(fixtures.map((v, i) => ({ ...v, url: 'https://fixture.invalid/' + reservation + '/' + i })));
    // Clear reports from earlier tests so this selection includes these ads.
    await page.request.get('/api/listings/top?refresh=1');
    // Sign in on a phone. The Market key test covers the same path on a desktop.
    const desktop = page.viewportSize()!;
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(pageUrl);
    const form = await marketSignIn(page);
    await form.getByLabel('Management key').fill(key);
    await form.getByRole('button').click();
    await expect(page).toHaveURL(pageUrl);
    await expect(page.getByRole('heading', { name: 'Monthly trends' })).toBeVisible();
    await expect(page.getByRole('combobox', { name: 'District' })).toHaveValue('1010');
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    await page.setViewportSize(desktop);
    const response = await page.request.get(endpoint + '?district=1&size=medium');
    expect(response.status()).toBe(200);
    expect(response.headers()['cache-control']).toBe('private, no-store');
    const data = await response.json();
    const company = data.agencies.find((a: { label: string }) => a.label === ad.agency_name);
    expect(company.months[monthOffset(current, -1)]).toMatchObject({ added: 5, offline: 5, sold: 1, soldDays: 10, days: 10, reduced: 5 });
    expect(data).toMatchObject({ tracked: 17, active: 1, checked: 0 });
    for (const query of ['?district=8888', '?size=constructor']) {
      expect((await page.request.get(endpoint + query)).status()).toBe(400);
    }
    expect((await page.request.get(endpoint, { headers: { Origin: 'https://example.org' } })).status()).toBe(403);
    await expect(page.getByRole('rowheader', { name: 'Salzburger Nachrichten' })).toBeVisible();
    await page.getByRole('button', { name: 'Agencies' }).click();
    const agency = page.getByRole('row').filter({ hasText: 'Sample agency' });
    await expect(agency.locator('[data-label="Time online change"]')).toHaveText('—');
    await page.locator('summary').filter({ hasText: 'Historic apartment' }).first().click();
    await expect(page.locator('details[open]')).toContainText('First seen');
    await expect(page.locator('details[open]')).toContainText('€306,000');
    await expect(page.getByRole('button', { name: /Lowest opening price/ })).toHaveCount(0);
    await page.getByLabel('Chart measure').selectOption('ask');
    await expect(page.getByText('Fewer than 30 ads. No trend shown.')).toBeVisible();
    await expect(page.getByLabel('Chart measure')).toHaveValue('ask');
    await page.getByLabel('Review month').selectOption('24');
    await expect(page.getByText('Month in progress.', { exact: false })).toBeVisible();
    await expect(page.getByRole('columnheader', { name: 'Time online change' })).toHaveCount(0);
    await page.getByLabel('Review month').selectOption('23');
    await page.getByLabel('Chart measure').selectOption('soldDays');
    await page.getByRole('group', { name: 'Select a month' }).getByRole('button').nth(10).click();
    await expect(page.getByLabel('Review month')).toHaveValue('22');
    await page.locator('main svg g').filter({ hasText: /^23$/ }).locator('path').click();
    await expect(page.getByRole('combobox', { name: 'District' })).toHaveValue('1230');
    await expect(page.getByRole('heading', { name: /Median asking price per m².*active ads/ })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Asking prices in Liesing now' })).toBeVisible();
    await expect(page.getByText('Too few active ads for a range')).toBeVisible();
    const listingsLink = page.getByRole('link', { name: /View listings in/ });
    await expect(listingsLink).toHaveAttribute('href', '/dashboard?district=1230');
    const district = page.getByRole('combobox', { name: 'District' });
    // The browser's option values are mutable. Only a known district may reach the link.
    await district.locator('option[value="1020"]').evaluate(option => option.setAttribute('value', '1020&other=1'));
    await district.selectOption('1020&other=1');
    await expect(listingsLink).toHaveAttribute('href', '/dashboard');
    await district.selectOption('1230');
    await expect(listingsLink).toHaveAttribute('href', '/dashboard?district=1230');
    await page.setViewportSize({ width: 320, height: 660 });
    await page.getByLabel('Floor area').selectOption('small');
    await expect(page.getByRole('heading', { name: 'No purchase ads for this selection' })).toBeVisible();
    await page.route('**/api/stats/market?*', route => route.fulfill({ status: 503, json: {} }), { times: 1 });
    await page.getByRole('button', { name: 'Check all Vienna listings' }).click();
    await page.getByRole('button', { name: 'Try again' }).click();
    await expect(page.getByRole('heading', { name: 'Monthly trends' })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
    await page.clock.install();
    const stalled = page.waitForRequest('**/api/stats/market?size=medium');
    await page.route('**/api/stats/market?size=medium', () => {}, { times: 1 });
    await page.getByLabel('Floor area').selectOption('medium');
    await stalled;
    await page.clock.fastForward(21_000);
    await expect(page.getByText('Market history took too long to load.')).toBeVisible();
    await page.getByRole('button', { name: 'Try again' }).click();
    await expect(page.getByRole('heading', { name: 'Monthly trends' })).toBeVisible();
    await seats.updateOne({ reservation }, { $set: { paid_until: new Date(0) } });
    await page.getByLabel('Floor area').selectOption('large');
    await expect(page.getByRole('link', { name: 'Already have Pro? Sign in' })).toBeVisible();
    for (const path of historyRoutes) expect((await page.request.get(path)).status()).toBe(402);
  } finally {
    await listings.deleteMany({ reservation });
    await seats.deleteOne({ reservation });
    await client.close();
  }
});

test('a paid buyer compares current asking prices while catch-up days stay out of the market counts', async ({ page }) => {
  const uri = process.env.MONGODB_URI || 'mongodb://localhost:27017/immo';
  test.skip(!/^mongodb:\/\/(localhost|127\.0\.0\.1)[:/]/.test(uri), 'uses local test seats');
  const client = await MongoClient.connect(uri);
  const db = client.db('immo');
  const reservation = randomBytes(32).toString('base64url');
  const key = 'immo_owner_' + randomBytes(32).toString('base64url');
  // 11:00 UTC falls on the same calendar day in Vienna all year.
  const noon = (ago: number) => new Date(Math.floor(Date.now() / 86400000 - ago) * 86400000 + 11 * 3600000);
  const dayKey = (ago: number) => new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Vienna' }).format(noon(ago));
  const label = (ago: number) => new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Vienna', day: 'numeric', month: 'short' }).format(noon(ago));
  const live = (bezirk: string, price: number, extra = {}) => ({ reservation, title: 'Live fixture', bezirk, area_m2: 50, rooms: 2,
    price_total: price, price_at_scrape: price, processed_at: Date.now() - 1000, source_enum: 'willhaben', first_scraped_at: noon(40), ...extra });
  const fixtures = [
    ...[200000, 250000, 300000, 350000, 400000].map(price => live('1070', price)),
    live('1070', 450000, { rooms: 4, area_m2: 100, price_at_scrape: 500000 }),
    ...Array.from({ length: 5 }, () => live('1080', 500000)),
    // One portal appears in full on a single day, and one ad is found gone on the first scan after a pause.
    ...Array.from({ length: 25 }, () => live('1090', 300000, { source_enum: 'tips', first_scraped_at: noon(1) })),
    live('1090', 300000, { listing_status: 'taken', taken_at: noon(9), url_is_valid: false, processed_at: noon(21).getTime() }),
  ];
  const scans = Array.from({ length: 46 }, (_, ago) => ago).filter(ago => ago < 10 || ago > 20)
    .map(ago => ({ reservation, started_at: noon(ago), finished_at: noon(ago), kind: 'full', ok: true }));
  try {
    await db.collection('mcp_seats').insertOne({ reservation, state: 'active', paid_until: new Date(Date.now() + 180000),
      owner_hash: createHash('sha256').update(key).digest('hex') });
    await db.collection('scan_runs').insertMany(scans);
    await db.collection('listings').insertMany(fixtures.map((v, i) => ({ ...v, url: 'https://fixture.invalid/' + reservation + '/' + i })));
    // Clear reports from earlier tests so this selection includes these ads.
    await page.request.get('/api/listings/top?refresh=1');
    await page.goto('/dashboard/taken');
    const form = await marketSignIn(page);
    await form.getByLabel('Management key').fill(key);
    await form.getByRole('button').click();
    await expect(page.getByRole('heading', { name: 'Asking prices in Vienna now' })).toBeVisible();

    const city = await (await page.request.get(endpoint)).json();
    await expect(page.getByText(/Report as of .* Vienna time/)).toBeVisible();
    expect(city.asOf).toBeGreaterThan(0);
    const find = (ago: number) => city.days.find((d: { day: string }) => d.day === dayKey(ago));
    expect(find(1)).toMatchObject({ added: 0, backlogIn: 25, scanned: true });
    expect(find(9)).toMatchObject({ offline: 0, backlogOut: 1, scanned: true });
    expect(find(15)).toMatchObject({ scanned: false });
    expect(city.gaps).toEqual([{ from: dayKey(20), to: dayKey(10), resumed: dayKey(9) }]);
    expect(city).toMatchObject({ widened: dayKey(1), week: null, staying: { followed: 12 } });
    expect(city.months.find((m: { month: string }) => m.month === dayKey(1).slice(0, 7))).toMatchObject({ backlogIn: 25, partial: true });

    await expect(page.getByText('Weekly totals appear after seven full days of scans')).toBeVisible();
    await expect(page.getByText('Not followed that long yet').first()).toBeVisible();
    await expect(page.getByText(`No scans ran from ${label(20)} to`).first()).toBeVisible();
    await page.getByText('Daily figures').click();
    const row = (ago: number) => page.getByRole('row').filter({ has: page.getByRole('rowheader', { name: label(ago), exact: true }) });
    await expect(row(1).getByRole('cell')).toHaveText(['0', '0', '25']);
    await expect(row(15)).toContainText('No scans');
    await page.getByLabel('Chart measure').selectOption('added');
    await page.getByLabel('Review month').selectOption(dayKey(1).slice(0, 7) === dayKey(0).slice(0, 7) ? '24' : '23');
    await expect(page.getByText('25 more recorded during catch-up')).toBeVisible();

    await expect(page.getByLabel('Compare by').locator('option')).toHaveText(['District', 'Rooms', 'Floor area', 'Budget', 'Portal']);
    await page.getByRole('button', { name: 'Neubau' }).click();
    await expect(page.getByRole('combobox', { name: 'District' })).toHaveValue('1070');
    await expect(page.getByRole('heading', { name: 'Asking prices in Neubau now' })).toBeVisible();
    await expect(page.getByText('Half of the 6 active ads ask €4,625 to €6,750')).toBeVisible();
    await expect(page.getByText(/below the Vienna median/)).toHaveCount(0);
    await expect(page.getByText('Neubau · €5,500 · 6 ads')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Neubau' })).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByText('1 of 6 ads with a first price · typical cut 10%')).toBeVisible();
    await expect(page.getByLabel('Compare by').locator('option')).toHaveText(['District', 'Rooms', 'Floor area', 'Budget']);
    await page.getByLabel('Compare by').selectOption('rooms');
    await expect(page.getByRole('heading', { name: 'Asking prices in Neubau by rooms' })).toBeVisible();
    await expect(page.getByRole('row').filter({ has: page.getByRole('rowheader', { name: '2 rooms' }) }).getByRole('cell'))
      .toHaveText(['5', '€300,000', '50 m²', '€6,000', '€5,000 to €7,000', '—']);
    await expect(page.getByRole('rowheader', { name: '4 rooms' })).toBeVisible();

    await page.getByText('How we check availability and calculate the figures').click();
    await expect(page.getByText('Every price here is an asking price.').getByRole('link', { name: /Statistics Austria/ }))
      .toHaveAttribute('href', /statistik\.at/);

    await page.getByLabel('Compare by').selectOption('district');
    await page.setViewportSize({ width: 320, height: 660 });
    await expect(page.getByRole('rowheader', { name: 'Rudolfsheim-Fünfhaus' })).toBeHidden();
    await page.getByRole('button', { name: 'Show all 23' }).click();
    await expect(page.getByRole('rowheader', { name: 'Rudolfsheim-Fünfhaus' })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);

    // Reopening a selection uses the same snapshot. Refresh must evict both reports.
    await db.collection('listings').updateMany({ reservation, bezirk: '1070' }, { $set: { listing_status: 'taken' } });
    const local = endpoint + '?district=1070';
    expect((await (await page.request.get(local)).json()).active).toBe(6);
    expect((await (await page.request.get(endpoint)).json()).asOf).toBe(city.asOf);
    await page.request.get('/api/listings/top?refresh=1');
    expect((await (await page.request.get(local)).json()).active).toBe(0);
    expect((await (await page.request.get(endpoint)).json()).active).toBe(city.active - 6);
  } finally {
    await db.collection('listings').deleteMany({ reservation });
    await db.collection('scan_runs').deleteMany({ reservation });
    await db.collection('mcp_seats').deleteOne({ reservation });
    await client.close();
  }
});
