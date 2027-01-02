import { execFileSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { MongoClient } from 'mongodb';
import { freeListings, freeWatches } from '../lib/site';
import { purchases, seedListings } from './listings-fixture';

const uri = process.env.MONGODB_URI || 'mongodb://localhost:27017/immo';
const random = () => randomBytes(32).toString('base64url');
const digest = (value: string) => createHash('sha256').update(value).digest('hex');
const total = freeListings + 2;
seedListings(() => {
  const homes = purchases();
  return [...homes, ...Array.from({ length: total - homes.length }, (_, i) => ({
    ...homes[4], url: 'https://fixture.invalid/more/' + i, title: 'More flat ' + i, price_total: 500000 + i * 1000,
    // Ads at one address share a card.
    address: 'Praterstraße ' + (40 + i) + ', 1020 Wien',
  }))];
});

const command = (action: string, who: string) => execFileSync(process.execPath, ['scripts/profile-pro.mjs', action, who],
  { env: { ...process.env, MONGODB_URI: uri }, stdio: 'pipe', encoding: 'utf8' }).trim();

test('a second free profile gets all of Pro on its own seat, beside the first one', async ({ browser, baseURL }) => {
  const client = await MongoClient.connect(uri);
  const db = client.db('immo');
  const accounts = db.collection<{ _id: string; email: string }>('web_accounts');
  const seats = db.collection<{ _id: number; account_id: string; reservation: string }>('mcp_seats');
  const people = ['first', 'second'].map(name => ({ token: random(), _id: 'acct_' + digest(random()),
    email: `${name}.${randomBytes(6).toString('hex')}@example.org` }));
  const ids = people.map(person => person._id);
  const [first, second] = people;
  const seat = (person: typeof first) => seats.findOne({ account_id: person._id });
  const signedIn = async ({ token }: typeof first) => {
    const context = await browser.newContext({ baseURL });
    await context.addCookies([{ name: 'immo_session', value: token, url: baseURL! }]);
    const headers = { origin: baseURL!, 'X-Immo-Profile': digest('form/' + token) };
    return { context, get: async (path: string) => context.request.get(path),
      post: (path: string, data: object) => context.request.post(path, { headers, data }) };
  };
  const mcp = async (key: string) => (await fetch(baseURL + '/api/mcp', { method: 'POST', headers: {
    Authorization: 'Bearer ' + key, Accept: 'application/json, text/event-stream', 'Content-Type': 'application/json',
  }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }) })).status;
  const sessions = [];
  try {
    await accounts.insertMany(people.map(({ _id, email, token }) => ({ _id, email, name: 'Alex', created_at: new Date(),
      last_sign_in: new Date(), sessions: [{ digest: digest(token), expires: new Date(Date.now() + 300000) }] })) as never);
    command('grant', first._id);
    const one = await signedIn(first), two = await signedIn(second);
    sessions.push(one, two);

    // Before the grant, the signed-in profile has the free version everywhere.
    expect(command('status', second.email)).toMatch(/Pro is not granted\. MCP key: no\.$/);
    expect(await (await two.get('/api/account')).json()).toMatchObject({ pro: false, profilePro: false });
    expect(await (await two.get('/api/listings/top?sort=price_asc')).json()).toMatchObject({ locked: true });
    for (const path of ['/api/saved-searches/alert', '/api/stats/taken']) expect((await two.get(path)).status()).toBe(402);

    // An email finds the profile in any case, but only its ID can change access.
    expect(() => command('grant', second.email)).toThrow();
    const [id] = command('status', second.email.toUpperCase()).split(' ');
    expect(id).toBe(second._id);
    command('grant', id);
    expect(command('status', id)).toMatch(/Pro is active\. MCP key: no\.$/);
    const [firstSeat, secondSeat] = [await seat(first), await seat(second)];
    expect([firstSeat!._id, secondSeat!._id].every(id => id <= 0)).toBe(true);
    expect(secondSeat!._id).toBeLessThan(firstSeat!._id);
    expect(secondSeat!.reservation).not.toBe(firstSeat!.reservation);

    // Every Pro feature.
    expect(await (await two.get('/api/account')).json()).toMatchObject({ pro: true, profilePro: true, admin: false });
    expect(await (await two.get('/api/me')).json()).toMatchObject({ is_pro: true });
    const everything = await (await two.get('/api/listings/top?sort=price_asc&limit=100')).json();
    expect(everything.listings).toHaveLength(total);
    expect(everything.locked).toBeFalsy();
    const map = await (await two.get('/api/listings/map?sort=price_asc')).json();
    expect(map.listings.length).toBeGreaterThan(freeListings);
    expect(map.locked).toBeFalsy();
    for (const path of ['/api/saved-searches/alert', '/api/stats/taken']) {
      expect((await two.get(path)).status(), path).toBe(200);
    }
    for (const { _id } of everything.listings.slice(0, freeWatches + 1)) {
      expect((await two.post('/api/account/watch', { id: _id, watch: true })).status()).toBe(204);
    }
    const page = await two.context.newPage();
    await page.goto('/alerts');
    await page.getByTestId('alert-chatid').fill('-100123456');
    await page.getByTestId('alert-submit').click();
    await expect(page.getByTestId('alert-item')).toHaveCount(1);
    await page.goto('/account');
    await expect(page.getByText('Pro is active')).toBeVisible();
    const keys = [];
    for (const session of [one, two]) {
      const created = await session.post('/api/beta/account', { action: 'profile-create' });
      expect(created.status()).toBe(200);
      keys.push((await created.json()).key);
    }
    expect(await Promise.all(keys.map(mcp))).toEqual([200, 200]);

    // Another grant keeps the key and alerts, and neither profile sees or ends the other's.
    command('grant', second._id);
    expect(await seat(second)).toMatchObject({ _id: secondSeat!._id, reservation: secondSeat!.reservation });
    expect(await Promise.all(keys.map(mcp))).toEqual([200, 200]);
    expect((await (await two.get('/api/saved-searches/alert')).json()).items).toHaveLength(1);
    expect(await (await one.get('/api/saved-searches/alert')).json()).toMatchObject({ items: [] });
    command('suspend', id);
    expect(command('status', id)).toMatch(/Pro is suspended\. MCP key: no\.$/);
    expect(await Promise.all(keys.map(mcp))).toEqual([200, 401]);
    expect(await (await one.get('/api/account')).json()).toMatchObject({ pro: true });
    expect(await (await two.get('/api/account')).json()).toMatchObject({ pro: false });
  } finally {
    for (const { context } of sessions) await context.close();
    const reservations = (await seats.find({ account_id: { $in: ids } }).toArray()).map(row => row.reservation);
    await db.collection('alert_subscriptions').deleteMany({ pro_reservation: { $in: reservations } });
    await seats.deleteMany({ account_id: { $in: ids } });
    await accounts.deleteMany({ _id: { $in: ids } });
    await client.close();
  }
});

test('a second free profile opens every house, home around Vienna and market report without a key', async ({ browser, baseURL }) => {
  const client = await MongoClient.connect(uri);
  const db = client.db('immo');
  const mark = 'https://fixture.invalid/second-profile/' + random() + '/';
  const people = ['first', 'second'].map(name => ({ _id: 'acct_' + digest(name + mark), name: 'Alex', email: name + '@example.org',
    created_at: new Date(), last_sign_in: new Date() }));
  const ids = people.map(person => person._id);
  const token = random();
  const homes = (collection: string, extra: object) => db.collection(collection).insertMany(Array.from({ length: total }, (_, i) => ({
    _id: mark + i, url: mark + i, title: 'Fixture ' + i, price_total: 700000 + i * 1000, area_m2: 140, rooms: 5,
    processed_at: Date.now() / 1000, ...extra })) as never);
  const context = await browser.newContext({ baseURL });
  try {
    await db.collection('web_accounts').insertMany(people.map((person, i) => ({ ...person,
      sessions: i ? [{ digest: digest(token), expires: new Date(Date.now() + 300000) }] : [] })) as never);
    await homes('vienna_houses', { source: 'wohnnet', postcode: '1210' });
    await homes('umland_homes', { kind: 'house', postcode: '2340', town: 'Mödling', station: 'Mödling', station_m: 1840, exact_pin: true });
    const { insertedId } = await db.collection('listings').insertOne({ url: mark + 'taken', source_enum: 'willhaben', title: 'Taken ' + mark,
      bezirk: '1010', listing_status: 'taken', taken_at: new Date(), first_scraped_at: new Date(), price_total: 400000, price_at_scrape: 420000, area_m2: 80 });
    await context.request.get('/api/listings/top?refresh=1');
    command('grant', ids[0]);
    await context.addCookies([{ name: 'immo_session', value: token, url: baseURL! }]);
    const page = await context.newPage();
    const reports = ['/api/stats/market', '/api/stats/taken', '/api/stats/taken-listings', '/api/stats/timeline',
      `/api/listings/${insertedId}/taken-detail`];
    const check = async (pro: boolean) => {
      for (const path of ['/vienna-houses', '/around-vienna']) {
        await page.goto(path);
        await expect(page.locator('main li')).toHaveCount(pro ? total : freeListings);
        await expect(page.getByTestId('pro-results')).toHaveCount(pro ? 0 : 1);
      }
      const houses = await (await context.request.get('/api/vienna-houses?all=1')).json();
      expect(houses.total).toBe(total);
      expect(houses.homes).toHaveLength(pro ? total : freeListings);
      for (const path of reports) expect((await context.request.get(path)).status(), path).toBe(pro ? 200 : 402);
      await page.goto('/dashboard/taken');
      await expect(page.getByRole('heading', { name: 'Asking prices in Vienna now' })).toHaveCount(pro ? 1 : 0);
      await expect(page.getByRole('link', { name: 'Already have Pro? Sign in' })).toHaveCount(pro ? 0 : 1);
    };
    await check(false);
    command('grant', ids[1]);
    await check(true);
    expect(command('status', ids[1])).toMatch(/Pro is active\. MCP key: no\.$/);
  } finally {
    await context.close();
    for (const name of ['vienna_houses', 'umland_homes', 'listings']) await db.collection(name).deleteMany({ url: { $regex: '^' + mark } });
    await db.collection('mcp_seats').deleteMany({ account_id: { $in: ids } } as never);
    await db.collection('web_accounts').deleteMany({ _id: { $in: ids } } as never);
    await client.close();
  }
});
