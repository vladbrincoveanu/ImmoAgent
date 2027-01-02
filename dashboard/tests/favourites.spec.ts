import { expect, test, type Page } from '@playwright/test';
import { MongoClient, ObjectId, type Document } from 'mongodb';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import sharp from 'sharp';
import { favouriteLimit } from '../lib/favourites';
import { purchases, seedListings } from './listings-fixture';

const digest = (value: string) => createHash('sha256').update(value).digest('hex');
const client = new MongoClient(process.env.MONGODB_URI || 'mongodb://localhost:27017/immo');
const db = () => client.db('immo');
const accounts = () => db().collection<Document & { _id: string }>('web_accounts');
const flats = purchases().slice(0, 2);
seedListings(() => flats);
const house = { _id: 'https://fixture.invalid/favourite/house', url: 'https://fixture.invalid/favourite/house', source: 'wohnnet', title: 'Fixture garden house',
  postcode: '1210', price_total: 690000, area_m2: 140, rooms: 5, first_scraped_at: Date.now() / 1000 - 9 * 86400 };
const houses = () => db().collection<{ _id: string }>('vienna_houses');
let ids: string[];

test.beforeAll(async ({ request }) => {
  await client.connect();
  await houses().deleteOne({ _id: house._id });
  await houses().insertOne({ ...house, processed_at: Date.now() / 1000 } as never);
  ids = await Promise.all(flats.map(async ({ url }) => String((await db().collection('listings').findOne({ url }))!._id)));
  await request.get('/api/listings/top?refresh=1');
});
test.afterAll(async () => {
  await houses().deleteOne({ _id: house._id });
  await client.close();
});

const card = (page: Page, name: string | null) => page.getByRole('article', { name: name! });
const step = (page: Page, home: string | null, name: string) =>
  card(page, home).getByRole('group', { name: /^Record a step/ }).getByRole('button', { name, exact: true }).click();
const noScroll = (page: Page) => expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);

async function signIn(page: Page, baseURL: string, extra = {}) {
  const _id = 'acct_' + digest(randomUUID()), token = randomBytes(32).toString('base64url');
  await accounts().insertOne({ _id, name: 'Alex', email: 'alex@example.org', created_at: new Date(), last_sign_in: new Date(),
    sessions: [{ digest: digest(token), expires: new Date(Date.now() + 300000) }], ...extra });
  await page.context().addCookies([{ name: 'immo_session', value: token, url: baseURL }]);
  return { _id, headers: { origin: baseURL, 'X-Immo-Profile': digest('form/' + token) }, stored: () => accounts().findOne({ _id }) };
}

test('a guest follows an apartment and a house from the first email to the contract on this device', async ({ page, browser, baseURL }) => {
  test.slow(); // One journey with two dozen steps.
  const sent: string[] = [], errors: string[] = [];
  page.on('request', request => { if (request.method() !== 'GET') sent.push(new URL(request.url()).pathname); });
  page.on('pageerror', error => errors.push(error.message));
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto('/dashboard/favourites');
  await expect(page.getByRole('heading', { name: 'Save your first home' })).toBeVisible();
  await page.goto('/dashboard?district=1210&type=house');
  await page.getByRole('article').filter({ hasText: house.title }).getByRole('button', { name: 'Add to favourites' }).click();
  await page.goto('/dashboard/listings/' + ids[0]);
  await page.getByRole('button', { name: 'Add to favourites' }).click();
  await expect(page.getByRole('button', { name: 'Favourite', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Favourites' }).click();
  await expect(page.getByRole('heading', { name: 'Favourites', level: 1 })).toBeVisible();
  const flat = card(page, flats[0].title), villa = card(page, house.title);
  await expect(page.getByRole('article')).toHaveCount(2);
  await expect(villa.getByRole('heading').getByRole('link')).toHaveAttribute('href', house.url);
  await expect(villa).toContainText('House in 1210 Floridsdorf');

  // Suggested steps, in the order of a real purchase, including a declined and then an accepted offer.
  await expect(flat.getByRole('status').first()).toHaveText('Not contacted');
  await step(page, flats[0].title, 'Email sent to agent');
  await step(page, flats[0].title, 'Exposé requested');
  await expect(flat.getByRole('status').first()).toContainText('Exposé requested · ');
  await step(page, flats[0].title, 'Exposé received');
  await step(page, flats[0].title, 'Viewing arranged');
  const nextWeek = new Date(Date.now() + 7 * 86400000).toISOString().slice(0, 10);
  await flat.getByLabel('Date').fill(nextWeek);
  await flat.getByRole('button', { name: 'Record step' }).click();
  await step(page, flats[0].title, 'Visited'); // The viewing was moved forward, so this still counts as the latest.
  await step(page, flats[0].title, 'Offer made');
  await expect(flat.getByLabel('Amount in €')).toBeFocused();
  await flat.getByLabel('Amount in €').fill('385000');
  await flat.getByRole('button', { name: 'Record step' }).click();
  await expect(flat.getByRole('status').first()).toContainText('Offer made · ');
  await expect(flat.getByRole('status').first()).toContainText('€385,000');
  for (const name of ['Offer declined', 'Offer made']) await step(page, flats[0].title, name);
  await flat.getByRole('button', { name: 'Record step' }).click();
  for (const name of ['Offer accepted', 'In financing', 'Financing approved', 'Contract signed']) await step(page, flats[0].title, name);
  await expect(flat.getByRole('listitem').filter({ hasText: /^Deal/ })).toHaveAttribute('aria-current', 'step');
  await flat.getByRole('button', { name: /^Delete Contract signed/ }).click();
  await expect(flat.getByRole('status').first()).toContainText('Financing approved');

  // The exposé says something else than the ad. Both stay visible, with the source.
  await flat.getByText('Exposé details').click();
  await flat.getByLabel('Fact').selectOption('Price');
  await flat.getByLabel('Value in €').fill('379000');
  await flat.getByLabel('Page (optional)').fill('p. 3');
  await flat.getByRole('button', { name: 'Save detail' }).click();
  await flat.getByLabel('Fact').selectOption('Energy class');
  await flat.getByRole('combobox', { name: 'Value' }).selectOption('B');
  await flat.getByRole('button', { name: 'Save detail' }).click();
  await expect(flat.getByRole('row').filter({ hasText: 'Price' })).toContainText('€' + flats[0].price_total!.toLocaleString('en-GB'));
  await expect(flat.getByRole('row').filter({ hasText: 'Price' })).toContainText('€379,000Exposé, p. 3');
  await expect(flat.getByRole('row').filter({ hasText: 'Energy class' })).toContainText('BExposé');

  // Mock pictures. The saved copy is small and has lost the camera data, and a broken file is named.
  const picture = await sharp({ create: { width: 2400, height: 1200, channels: 3, background: '#78a' } })
    .withExif({ IFD0: { Copyright: 'SECRET-CAMERA-DATA' } }).jpeg().toBuffer();
  expect(picture.includes('SECRET-CAMERA-DATA')).toBe(true);
  await flat.getByText('Your photos').click();
  await flat.getByLabel('Add photos').setInputFiles([{ name: 'kitchen.jpg', mimeType: 'image/jpeg', buffer: picture },
    { name: 'broken.png', mimeType: 'image/png', buffer: Buffer.from('not a picture') }]);
  await expect(flat.getByRole('alert')).toHaveText('Couldn’t read broken.png. Use JPEG, PNG or WebP.');
  const mine = flat.getByRole('img', { name: `Your photo 1 of ${flats[0].title}` });
  await expect(mine).toBeVisible();
  expect(await mine.evaluate(async (image: HTMLImageElement) => {
    const bytes = await (await fetch(image.src)).text();
    return [image.naturalWidth, image.naturalHeight, bytes.includes('SECRET')];
  })).toEqual([1600, 800, false]);
  await flat.getByLabel('Private note').fill('Ask about the roof');

  await page.reload();
  await expect(flat.getByRole('status').first()).toContainText('Financing approved');
  await expect(flat.getByText('Exposé details (2)')).toBeVisible();
  await flat.getByText('Your photos (1)').click();
  await expect(mine).toBeVisible();
  await page.getByRole('group', { name: 'Show' }).getByRole('button', { name: 'Not contacted 1' }).click();
  await expect(flat).toBeHidden();
  await expect(villa).toBeVisible();
  await page.getByRole('button', { name: 'All 2' }).click();
  for (const width of [320, 768, 1280]) { await page.setViewportSize({ width, height: 800 }); await noScroll(page); }

  // A shared list holds the homes and nothing the buyer recorded. Old links still work.
  const friend = await browser.newPage({ baseURL });
  await friend.goto('/dashboard/shortlist#' + [ids[0], encodeURIComponent(house.url)].join(','));
  await expect(friend).toHaveURL(/\/dashboard\/favourites#/);
  await expect(friend.getByRole('heading', { name: 'Shared favourites' })).toBeVisible();
  await expect(friend.getByRole('article')).toHaveCount(2);
  await expect(card(friend, house.title)).toContainText('€690,000');
  await expect(friend.getByText(/Ask about the roof|Financing approved|379,000|Your photos/)).toHaveCount(0);
  await friend.close();

  // A stray tap on the heart keeps the records. Removing the home deletes its photos too.
  await flat.getByRole('button', { name: 'Favourite', exact: true }).click();
  await flat.getByRole('button', { name: 'Keep' }).click();
  await expect(flat.getByLabel('Private note')).toHaveValue('Ask about the roof');
  await flat.getByRole('button', { name: 'Favourite', exact: true }).click();
  await flat.getByRole('button', { name: 'Remove', exact: true }).click();
  await expect(page.getByRole('article')).toHaveCount(1);
  await expect.poll(() => page.evaluate(() => new Promise(resolve => {
    const open = indexedDB.open('immo-favourite-photos');
    open.onsuccess = () => { const all = open.result.transaction('photos').objectStore('photos').count(); all.onsuccess = () => { open.result.close(); resolve(all.result); }; };
  }))).toBe(0);
  expect(sent.filter(path => !path.startsWith('/api/web-analytics') && /account|favourite|home|photo|listings/.test(path))).toEqual([]);
  expect(errors).toEqual([]);
});

test('an account keeps favourites, records and email choices, and shows a price change', async ({ page, baseURL }) => {
  const user = await signIn(page, baseURL!);
  try {
    // Saved before signing in, with a step. Nothing moves until the buyer says so.
    await page.addInitScript(([id, url]) => { if (!localStorage.getItem('immo-buyer-list')) localStorage.setItem('immo-buyer-list', JSON.stringify({
      saved: [id, url], hidden: [], notes: { [id]: 'Stays here' }, since: { [id]: Date.now() - 3 * 86400000 },
      tracks: { [id]: { steps: [{ key: 'first', kind: 'emailed', on: '2027-01-01', at: '2027-01-01' }], details: {} } } })); }, [ids[0], house.url]);
    await page.goto('/dashboard/favourites');
    await expect(page.getByText('Not in your account yet: 2 favourites on this device.')).toBeVisible();
    expect((await user.stored())!.favourites).toBeUndefined();
    await page.getByRole('button', { name: 'Move to my account' }).click();
    await expect(page.getByText('Not in your account yet')).toHaveCount(0);
    const flat = card(page, flats[0].title);
    await expect(flat.getByRole('status').first()).toContainText('Email sent to agent');
    await expect(flat.getByLabel('Private note')).toHaveValue('Stays here');
    const account = (await user.stored())!;
    expect(account.favourites.map((home: Document) => [home.id, home.price])).toEqual([[ids[0], flats[0].price_total], [house.url, 690000]]);
    expect(JSON.stringify(account)).not.toContain('Stays here');

    await page.goto('/dashboard/listings/' + ids[1]);
    await page.getByRole('button', { name: 'Add to favourites' }).click();
    await expect(page.getByRole('button', { name: 'Favourite', exact: true })).toBeVisible();
    expect((await user.stored())!.favourites).toHaveLength(3);

    // The ad gets cheaper after it was saved.
    const was = flats[0].price_total!;
    await db().collection('listings').updateOne({ _id: new ObjectId(ids[0]) }, { $set: { price_total: was - 20000,
      price_history: [{ price_total: was, recorded_at: new Date(Date.now() - 86400000).toISOString() }] } });
    await page.goto('/dashboard/favourites');
    await expect(flat).toContainText('€20,000 less than when you saved it');
    await page.getByRole('button', { name: 'Price changed 1' }).click();
    await expect(page.getByRole('article').filter({ visible: true })).toHaveCount(1);
    await page.getByRole('button', { name: 'All 3' }).click();

    // Emails are off until asked for. Turning them on never reports a change from before.
    const emails = page.getByRole('switch', { name: 'Email me when the price of a favourite in my account changes' });
    await expect(emails).not.toBeChecked();
    await expect(flat.getByLabel('Email me price changes')).toHaveCount(0);
    await emails.click();
    await expect(flat.getByLabel('Email me price changes')).toBeChecked();
    let now = (await user.stored())!;
    expect(now.favourite_emails).toBeInstanceOf(Date);
    expect(now.favourites.map((home: Document) => home.price)).toEqual([null, null, null]);
    await flat.getByLabel('Email me price changes').click();
    await expect.poll(async () => (await user.stored())!.favourites.map((home: Document) => !!home.muted)).toEqual([true, false, false]);
    await page.reload();
    await expect(flat.getByLabel('Email me price changes')).not.toBeChecked();

    // This page does not know yet what the buyer recorded on a phone. Recording here must keep it.
    const phone = (data: object) => page.request.post('/api/account/favourites', { headers: user.headers, data });
    expect((await phone({ id: house.url, step: { key: 'phone', kind: 'emailed', on: '2027-01-01', at: '2027-01-01' } })).status()).toBe(200);
    expect((await phone({ id: house.url, fact: 'area', detail: { value: 151, source: 'expose', ref: 'p. 2', on: '2027-01-01' } })).status()).toBe(200);
    await step(page, house.title, 'Agent called');
    await expect.poll(async () => (await user.stored())!.tracking.map((home: Document) => [home.id, home.steps.at(-1).kind]))
      .toEqual([[ids[0], 'emailed'], [house.url, 'called']]);
    const villa = (await user.stored())!.tracking[1];
    expect([villa.steps.length, villa.details.area.value]).toEqual([2, 151]);
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    await expect(card(page, house.title).getByText('All steps (2)')).toBeVisible();
    await expect(card(page, house.title).getByText('Exposé details (1)')).toBeVisible();
    // A copy of the same home that stayed on this device brings its own steps along and replaces nothing.
    await page.evaluate(url => localStorage.setItem('immo-buyer-list', JSON.stringify({ saved: [url], hidden: [], notes: {}, tracks: { [url]: {
      steps: [{ key: 'phone', kind: 'emailed', on: '2027-01-01', at: '2027-01-01' }, { key: 'device', kind: 'expose_needed', on: '2027-01-01', at: '2027-01-01' }],
      details: { area: { value: 1, source: 'own', on: '2027-01-01' } } } } })), house.url);
    await page.reload();
    await page.getByRole('button', { name: 'Move to my account' }).click();
    await expect(card(page, house.title).getByText('All steps (3)')).toBeVisible();
    const joined = (await user.stored())!;
    expect([joined.favourites.length, joined.tracking[1].steps.map((one: Document) => one.key).filter((key: string) => /phone|device/.test(key)),
      joined.tracking[1].details.area.value]).toEqual([3, ['phone', 'device'], 151]);
    await page.route('**/api/account/favourites', route => route.request().method() === 'POST' ? route.abort() : route.continue());
    await step(page, house.title, 'Exposé requested');
    await expect(page.getByText('Couldn’t save your last change. Try again.')).toBeVisible();
    await expect(card(page, house.title).getByRole('status').first()).toContainText('Agent called');
    await page.unroute('**/api/account/favourites');

    await emails.click();
    await expect.poll(async () => (await user.stored())!.favourite_emails).toBeUndefined();
    await card(page, house.title).getByRole('button', { name: 'Favourite', exact: true }).click();
    await card(page, house.title).getByRole('button', { name: 'Remove', exact: true }).click();
    await expect(page.getByRole('article')).toHaveCount(2);
    now = (await user.stored())!;
    expect([now.favourites.length, now.tracking.length, now.watching, now.recent]).toEqual([2, 1, undefined, undefined]);

    await page.goto('/account');
    await expect(page.locator('#favourites')).toContainText('You have 2 favourites.');
    await page.getByRole('link', { name: 'Open favourites' }).click();
    await expect(page).toHaveURL(/\/dashboard\/favourites$/);
  } finally {
    await db().collection('listings').updateOne({ _id: new ObjectId(ids[0]) }, { $set: { price_total: flats[0].price_total, price_history: (flats[0] as Document).price_history ?? [] } });
    await accounts().deleteOne({ _id: user._id });
  }
});

test('the favourites endpoint guards the account, its limit and its input', async ({ page, baseURL }) => {
  const filler = Array.from({ length: favouriteLimit - 1 }, () => ({ id: randomBytes(12).toString('hex'), price: 1, since: new Date() }));
  const user = await signIn(page, baseURL!, { favourites: filler });
  const post = (data: object, extra = {}) => page.request.post('/api/account/favourites', { headers: { ...user.headers, ...extra }, data });
  try {
    expect((await post({ add: [{ id: ids[0] }] }, { origin: 'https://example.org' })).status()).toBe(400);
    expect((await post({ add: [{ id: ids[0] }] }, { 'X-Immo-Profile': 'someone-else' })).status()).toBe(409);
    expect((await page.request.get('/api/account/favourites', { headers: { 'X-Immo-Profile': 'someone-else' } })).status()).toBe(409);
    for (const bad of [{}, { add: [{ id: 'javascript:alert(1)' }] }, { id: ids[0], step: { key: 'a', kind: 'bought', on: '2027-01-01', at: '2027-01-01' } },
      { id: ids[0], fact: 'price', detail: { value: 'cheap', source: 'expose', on: '2027-01-01' } },
      { id: ids[0], fact: 'address', detail: { value: 'A 1', source: 'mailbox', on: '2027-01-01' } },
      { id: ids[0], fact: 'sessions', detail: null }]) expect((await post(bad)).status()).toBe(400);
    expect((await post({ add: [{ id: randomBytes(12).toString('hex') }] })).status()).toBe(404);
    // Two tabs adding at once cannot pass the limit.
    const both = await Promise.all([post({ add: [{ id: ids[0] }] }), post({ add: [{ id: ids[1] }] })]);
    expect(both.map(res => res.status()).sort()).toEqual([200, 403]);
    expect((await user.stored())!.favourites).toHaveLength(favouriteLimit);
    // Records need a favourite to belong to.
    expect((await post({ id: house.url, step: { key: 'a', kind: 'called', on: '2027-01-01', at: '2027-01-01' } })).status()).toBe(404);
    // Two changes at the same moment are both kept, and deleting the last one leaves nothing behind.
    const own = (await user.stored())!.favourites.at(-1).id, filled = filler[0].id;
    const change = (id: string, key: string) => post({ id, step: { key, kind: 'called', on: '2027-01-01', at: '2027-01-01' } });
    await Promise.all([change(own, 'a'), change(filled, 'b'), change(own, 'c'), post({ id: filled, fact: 'price', detail: { value: 1, source: 'own', on: '2027-01-01' } })]);
    const tracking = (await user.stored())!.tracking as Document[];
    expect(tracking.map(home => home.steps.length).sort()).toEqual([1, 2]);
    await Promise.all([post({ id: own, undo: 'a' }), post({ id: own, undo: 'c' }), post({ id: filled, undo: 'b' }), post({ id: filled, fact: 'price', detail: null })]);
    expect((await user.stored())!.tracking ?? []).toEqual([]);
    expect((await page.request.get('/api/homes?url=' + encodeURIComponent('https://fixture.invalid/unknown'))).status()).toBe(404);
    expect((await page.request.get('/api/homes?url=file:///etc/passwd')).status()).toBe(400);
  } finally { await accounts().deleteOne({ _id: user._id }); }
});

test('the site does not offer price emails while the mail job is off', async ({ page, baseURL }) => {
  const user = await signIn(page, baseURL!, { favourites: [{ id: ids[0], price: 1, since: new Date() }] });
  try {
    await page.route('**/api/account', async route => {
      const res = await route.fetch(), body = await res.json();
      await route.fulfill({ response: res, json: { ...body, favourites: { ...body.favourites, mail: false } } });
    });
    await page.goto('/dashboard/favourites');
    await expect(card(page, flats[0].title)).toContainText('Saved ');
    await expect(page.getByText(/Email me/)).toHaveCount(0);
  } finally { await accounts().deleteOne({ _id: user._id }); }
});
