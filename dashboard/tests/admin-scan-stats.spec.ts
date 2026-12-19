import { execFileSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { test, expect } from '@playwright/test';
import { MongoClient } from 'mongodb';

const uri = process.env.MONGODB_URI || 'mongodb://localhost:27017/immo';
const random = () => randomBytes(32).toString('base64url');
const digest = (token: string) => createHash('sha256').update(token).digest('hex');
const api = '/api/admin/scan-stats';
const DAY = 86400000;

test('only an admin sees new listings, scan runs and the re-check backlog', async ({ context, page, baseURL }) => {
  test.skip(!baseURL?.includes('localhost') || !/^mongodb:\/\/(localhost|127\.0\.0\.1)[:/]/.test(uri));
  const client = await MongoClient.connect(uri);
  const db = client.db('immo');
  const accounts = db.collection<{ _id: string; sessions: { digest: string; expires: Date }[] }>('web_accounts');
  const id = 'acct_' + digest(random()), other = 'acct_' + digest(random());
  const admin = random(), guest = random();
  // Unique publishers keep every assertion independent of the other rows in the database.
  const publisher = 'fixture_' + randomBytes(4).toString('hex'), idle = publisher + '_idle';
  const now = Date.now();
  const expires = new Date(now + 300000);
  const profile = { email: 'alex@example.org', name: 'Alex', created_at: new Date(), last_sign_in: new Date() };
  const listing = (source_enum: string, fields: object) => ({ url: 'https://fixture.invalid/' + random(), source_enum, ...fields });
  const signIn = (value: string) => context.addCookies([{ name: 'immo_session', value, url: baseURL! }]);
  const cells = (table: string, row: string) => page.getByRole('table', { name: table }).getByRole('row')
    .filter({ has: page.getByRole('rowheader', { name: row, exact: true }) }).locator('th,td');
  try {
    await accounts.insertMany([
      { ...profile, _id: id, sessions: [{ digest: digest(admin), expires }] },
      { ...profile, _id: other, sessions: [{ digest: digest(guest), expires }] },
    ]);
    execFileSync(process.execPath, ['scripts/profile-admin.mjs', 'grant', id],
      { env: { ...process.env, MONGODB_URI: uri }, stdio: 'pipe' });
    await db.collection('listings').insertMany([
      // The scraper stores first_scraped_at as Unix seconds.
      listing(publisher, { first_scraped_at: now / 1000, availability_checked_at: new Date(now - 3600000) }),
      listing(publisher, { first_scraped_at: now / 1000, availability_checked_at: new Date(now - 3 * DAY) }),
      listing(publisher, { first_scraped_at: (now - 20 * DAY) / 1000, listing_status: 'taken', taken_at: new Date(now) }),
      listing(idle, { first_scraped_at: now / 1000 }),
      listing(idle, { first_scraped_at: (now - 20 * DAY) / 1000, listing_status: 'taken', taken_at: new Date(now) }),
      listing(idle, { first_scraped_at: (now - 20 * DAY) / 1000, listing_status: 'taken', taken_at: new Date(now) }),
    ]);
    await db.collection('scan_runs').insertMany([
      { started_at: new Date(now - 125000), finished_at: new Date(now), kind: 'full', ok: true, error: null, new: 7, updated: 3,
        publishers: { [publisher]: { returned: 40, saved: 12, healthy: false }, [idle]: { returned: 5, saved: 5, healthy: true } } },
      { started_at: new Date(now - 3600000), finished_at: new Date(now - 3570000), kind: 'hourly', ok: false,
        error: 'Fixture publisher timed out', new: 0, updated: 0,
        publishers: { [publisher]: { returned: 0, saved: null, healthy: null } } },
    ]);

    // Same access checks as /api/admin/demand: a bearer header decides alone, otherwise the session does.
    const bearer = (password: string) => page.request.get(api, { headers: { Authorization: 'Bearer ' + password } });
    expect((await page.request.get(api)).status()).toBe(401);
    expect((await bearer('invalid')).status()).toBe(401);
    if (process.env.ADMIN_PASSWORD) expect((await bearer(process.env.ADMIN_PASSWORD)).status()).toBe(200);

    await signIn(guest);
    expect((await page.request.get(api)).status()).toBe(401);
    await page.goto('/admin');
    await expect(page).toHaveURL(/\/account$/);
    await expect(page.getByRole('heading', { name: 'Scan statistics' })).toHaveCount(0);

    await signIn(admin);
    expect((await bearer('invalid')).status()).toBe(401);
    expect((await page.request.get(api, { headers: { 'X-Immo-Profile': 'stale' } })).status()).toBe(403);
    expect((await page.request.get(api, { headers: { origin: 'https://other.invalid' } })).status()).toBe(403);
    await page.goto('/admin');
    await expect(page.getByRole('heading', { name: 'Scan statistics' })).toBeVisible();

    const days = page.getByRole('table', { name: 'New and removed listings, last 14 days' });
    await expect(days.locator('tbody tr')).toHaveCount(14);
    const today = days.locator('tbody tr').first().locator('th,td');
    await expect(today.first()).toHaveText(new Date(now).toISOString().slice(0, 10));
    const columns = await days.getByRole('columnheader').allTextContents();
    await expect(today.nth(columns.indexOf(publisher + ' new / removed'))).toHaveText('2 / 1');
    await expect(today.nth(columns.indexOf(idle + ' new / removed'))).toHaveText('1 / 2');
    expect(Number(await today.nth(columns.indexOf('Total new')).textContent())).toBeGreaterThanOrEqual(3);
    expect(Number(await today.nth(columns.indexOf('Total removed')).textContent())).toBeGreaterThanOrEqual(3);

    const runs = page.getByRole('table', { name: 'Last 20 scan runs' });
    const full = runs.getByRole('row').filter({ hasText: '2 min 5 s' });
    await expect(full).toContainText('full');
    await expect(full.getByRole('cell', { name: 'OK', exact: true })).toBeVisible();
    await expect(full.getByRole('cell', { name: '12 / 40 unhealthy' })).toHaveClass('bad');
    await expect(full.getByRole('cell', { name: '5 / 5', exact: true })).not.toHaveClass('bad');
    const failed = runs.getByRole('row').filter({ hasText: 'hourly' }).filter({ hasText: '30 s' });
    await expect(failed.getByRole('cell', { name: 'Fixture publisher timed out' })).toHaveClass('bad');
    await expect(failed.getByRole('cell', { name: '— / 0', exact: true })).toBeVisible();

    const oldest = await page.evaluate(ms => new Date(ms).toLocaleString('en-GB'), now - 3 * DAY);
    await expect(cells('Re-check backlog', publisher)).toHaveText([publisher, '2', '1', oldest]);
    await expect(cells('Re-check backlog', idle)).toHaveText([idle, '1', '0', '1 never checked']);

    // The collection stays empty until the scraper records its runs.
    await page.route('**' + api, async route => {
      const response = await route.fetch();
      await route.fulfill({ response, json: { ...await response.json(), runs: [] } });
    });
    await page.reload();
    await expect(page.getByText('Last 20 scan runs: none recorded yet.')).toBeVisible();
    await expect(runs).toHaveCount(0);
  } finally {
    await accounts.deleteMany({ _id: { $in: [id, other] } });
    await db.collection('listings').deleteMany({ source_enum: { $in: [publisher, idle] } });
    await db.collection('scan_runs').deleteMany({ [`publishers.${publisher}`]: { $exists: true } });
    await client.close();
  }
});
