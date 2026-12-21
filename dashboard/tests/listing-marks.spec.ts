import { expect, test, type BrowserContext } from '@playwright/test';
import { MongoClient } from 'mongodb';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { purchases, seedListings } from './listings-fixture';

const uri = process.env.MONGODB_URI || 'mongodb://localhost:27017/immo';
const digest = (token: string) => createHash('sha256').update(token).digest('hex');
const home = randomUUID();
const flats = purchases();
// The newer ad represents this home in every list.
const older = { ...flats[5], title: 'Same home, older ad', url: 'https://fixture.invalid/' + randomUUID(), property_id: home,
  processed_at: flats[0].processed_at - 86400 * 2, source_enum: 'immokurier' };
const newer = { ...flats[5], title: 'Same home, newer ad', url: 'https://fixture.invalid/' + randomUUID(), property_id: home,
  processed_at: flats[0].processed_at };
const coop = { title: 'Fixture co-op', url: 'https://fixture.invalid/coop/' + randomUUID(), builder_url: 'https://www.gesiba.at/' + randomUUID(),
  coop_source: 'bautraeger_direct', source_enum: 'genossenschaft', is_genossenschaft: true, buyable: false, bezirk: '1100', address: 'Quellenstraße 1, 1100 Wien', rooms: 2, area_m2: 55,
  price_total: 700, url_is_valid: true, processed_at: new Date(), image_url: '/vienna-small.webp' };
seedListings(() => [...flats.slice(0, 5), older, newer, coop]);

async function profile(context: BrowserContext, baseURL: string, extra: object = {}) {
  const client = await MongoClient.connect(uri);
  const db = client.db('immo');
  const id = 'acct_' + digest(randomUUID());
  const token = randomBytes(32).toString('base64url');
  const now = new Date();
  await db.collection('web_accounts').insertOne({ _id: id as never, name: 'Alex', email: 'alex@example.org', created_at: now,
    last_sign_in: now, sessions: [{ digest: digest(token), expires: new Date(Date.now() + 300000) }], ...extra });
  await context.addCookies([{ name: 'immo_session', value: token, url: baseURL }]);
  const saved = () => db.collection<{ _id: string; recent?: { id: string; shared_at?: Date }[] }>('web_accounts').findOne({ _id: id });
  return {
    db, saved, headers: { origin: baseURL, 'X-Immo-Profile': digest('form/' + token) },
    id: async (url: string) => String((await db.collection('listings').findOne({ url }))!._id),
    async close() {
      await db.collection('web_accounts').deleteOne({ _id: id as never });
      await client.close();
    },
  };
}

test('each profile sees which homes it has viewed or shared, once it turns marks on', async ({ browser, page, baseURL }) => {
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  const alex = await profile(page.context(), baseURL!);
  const other = await browser.newContext({ baseURL });
  const sam = await profile(other, baseURL!, { history_since: new Date(), history_limit: 200 });
  const card = (title: string) => page.locator('.listing-card').filter({ hasText: title });
  const mark = (title: string) => card(title).getByTestId('listing-mark');
  try {
    // Without consent a visit leaves no trace.
    await page.goto('/dashboard?district=1010');
    await card('Fixture flat 1').click();
    await page.getByRole('button', { name: 'Back to dashboard' }).click();
    await expect(page.getByTestId('listing-mark')).toHaveCount(0);
    expect((await alex.saved())?.recent).toBeUndefined();

    await Promise.all([page.waitForEvent('load'), page.getByRole('button', { name: 'Turn on marks' }).click()]);
    await expect(page).toHaveURL(/district=1010/);
    await expect(page.getByRole('button', { name: 'Turn on marks' })).toHaveCount(0);
    await card('Fixture flat 1').click();
    await page.getByRole('button', { name: 'Back to dashboard' }).click();
    await expect(mark('Fixture flat 1')).toHaveText('Viewed');
    await expect(mark('Fixture flat 2')).toHaveCount(0);

    await card('Fixture flat 2').click();
    await page.getByRole('dialog').getByRole('button', { name: 'Share listing' }).click();
    await page.getByRole('button', { name: 'Back to dashboard' }).click();
    await expect(mark('Fixture flat 2')).toHaveText('Shared');
    // Opening it again must not turn "Shared" back into "Viewed".
    const again = page.waitForResponse(res => res.url().endsWith('/api/account/history'));
    await page.goto('/dashboard/listings/' + await alex.id(flats[1].url));
    expect((await again).status()).toBe(204);
    await page.goto('/dashboard');
    await expect(mark('Fixture flat 2')).toHaveText('Shared');
    await expect(mark('Fixture flat 1')).toHaveText('Viewed');

    // The home stays marked when another publisher's ad represents it.
    await page.goto('/dashboard/listings/' + await alex.id(older.url));
    await expect.poll(async () => (await alex.saved())?.recent?.length).toBe(3);
    await page.goto('/dashboard');
    await expect(mark('Same home, newer ad')).toHaveText('Viewed');
    await page.goto('/dashboard/map');
    await expect(page.getByTestId('slim-listing-card').filter({ hasText: 'Fixture flat 2' }).getByTestId('listing-mark')).toHaveText('Shared');

    const theirs = await other.newPage();
    const loaded = theirs.waitForResponse(res => res.url().endsWith('/api/account/marks'));
    await theirs.goto('/dashboard');
    expect(await (await loaded).json()).toEqual({});
    await expect(theirs.locator('.listing-card').first()).toBeVisible();
    await expect(theirs.getByTestId('listing-mark')).toHaveCount(0);
  } finally {
    await alex.close();
    await sam.close();
    await other.close();
  }
});

test('a co-op flat opened at its provider is marked as viewed', async ({ page, baseURL }) => {
  const alex = await profile(page.context(), baseURL!, { history_since: new Date(), history_limit: 200 });
  try {
    await page.context().route('https://www.gesiba.at/**', route => route.fulfill({ body: 'Provider' }));
    await page.goto('/coop?bezirk=1100');
    const row = page.getByTestId('coop-item').filter({ hasText: 'Quellenstraße' });
    await row.locator('.coop-offer').click();
    await expect(row.getByTestId('listing-mark')).toHaveText('Viewed');
    expect((await alex.saved())?.recent).toMatchObject([{ id: await alex.id(coop.url) }]);
  } finally {
    await alex.close();
  }
});

test('history turned on before marks keeps its 20 opened homes and stores no shares', async ({ page, baseURL }) => {
  const recent = Array.from({ length: 20 }, () => ({ id: randomBytes(12).toString('hex'), viewed_at: new Date() }));
  const alex = await profile(page.context(), baseURL!, { history_since: new Date(), recent });
  const post = async (url: string, shared = false) => page.request.post('/api/account/history', {
    data: { id: await alex.id(url), shared }, headers: alex.headers });
  try {
    await post(flats[0].url, true);
    expect((await alex.saved())?.recent?.map(view => view.id)).toEqual(recent.map(view => view.id));
    await post(flats[0].url);
    expect((await alex.saved())?.recent).toHaveLength(20);
    expect((await alex.saved())?.recent?.[0]).toEqual({ id: await alex.id(flats[0].url), viewed_at: expect.any(Date) });
    // Marks are a new use of this history, so they wait for new consent.
    await page.goto('/dashboard');
    await expect(page.locator('.listing-card').filter({ hasText: 'Fixture flat 1' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Turn on marks' })).toBeVisible();
    await expect(page.getByTestId('listing-mark')).toHaveCount(0);
    await page.goto('/account');
    await page.getByRole('button', { name: 'Turn on marks' }).click();
    await expect(page.getByRole('button', { name: 'Turn on marks' })).toHaveCount(0);
    await post(flats[1].url);
    await post(flats[0].url, true);
    const saved = (await alex.saved())?.recent;
    expect(saved).toHaveLength(21);
    expect(saved?.[0].shared_at).toBeInstanceOf(Date);
    await page.reload();
    await expect(page.getByText(/^Shared · /)).toHaveCount(1);
    // Someone else's marker cannot read these marks.
    expect((await page.request.get('/api/account/marks', { headers: { 'X-Immo-Profile': 'guest' } })).status()).toBe(409);
  } finally {
    await alex.close();
  }
});
