import { expect, test } from '@playwright/test';
import { MongoClient, type Document } from 'mongodb';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { proWatches } from '../lib/site';
import { purchases, seedListings } from './listings-fixture';

const digest = (value: string) => createHash('sha256').update(value).digest('hex');
const flats = purchases().slice(0, 3);
seedListings(() => flats);

test('a signed-in visitor watches one home for free and more with Pro', async ({ page, browser, baseURL }) => {
  const client = await MongoClient.connect(process.env.MONGODB_URI || 'mongodb://localhost:27017/immo');
  const db = client.db('immo');
  const accounts = db.collection<Document & { _id: string }>('web_accounts');
  const seats = db.collection<Document>('mcp_seats');
  const _id = 'acct_' + digest(randomUUID()), token = randomBytes(32).toString('base64url');
  const later = new Date(Date.now() + 300000);
  const ids = await Promise.all(flats.map(async ({ url }) => String((await db.collection('listings').findOne({ url }))!._id)));
  const watched = async () => (await accounts.findOne({ _id }))?.watching?.map((home: { id: string; price: number }) => [home.id, home.price]) ?? [];
  const button = page.getByRole('button', { name: /^(Watch this flat|Watching)$/ });
  const status = page.locator('.watch-listing').getByRole('status');
  await accounts.insertOne({ _id, name: 'Alex', email: 'alex@example.org', created_at: new Date(), last_sign_in: new Date(),
    sessions: [{ digest: digest(token), expires: later }] });
  const seat = randomUUID();
  try {
    await page.context().addCookies([{ name: 'immo_session', value: token, url: baseURL! }]);
    await page.goto('/dashboard/listings/' + ids[0]);
    await expect(status).toHaveText('Get an email if the price drops or the ad is taken down.');
    await button.click();
    await expect(button).toHaveText('Watching');
    await expect(button).toHaveAttribute('aria-pressed', 'true');
    expect(await watched()).toEqual([[ids[0], flats[0].price_total]]);

    // The same state shows in the property panel, and a second home needs Pro.
    await page.goto('/dashboard?district=1010');
    await page.locator('.listing-card').filter({ hasText: flats[0].title }).click();
    await expect(button).toHaveText('Watching');
    await page.goto('/dashboard/listings/' + ids[1]);
    await button.click();
    await expect(status).toHaveText('You can watch one home for free. Change it or watch up to 20 with Pro.');
    await expect(status.getByRole('link', { name: /with Pro/ })).toHaveAttribute('href', '/mcp');
    expect(await watched()).toHaveLength(1);

    await seats.insertOne({ _id: 0 as never, account_id: _id, state: 'active', reservation: seat, paid_until: later });
    await button.click();
    await expect(button).toHaveText('Watching');
    expect(await watched()).toHaveLength(2);

    // Two tabs adding at once cannot pass the limit.
    await accounts.updateOne({ _id }, { $set: { watching: Array.from({ length: proWatches - 1 }, () => ({ id: randomBytes(12).toString('hex'), price: 1, since: new Date() })) } });
    const headers = { origin: baseURL!, 'X-Immo-Profile': digest('form/' + token) };
    const add = (id: string, extra = {}) => page.request.post('/api/account/watch', { headers: { ...headers, ...extra }, data: { id, watch: true } });
    const results = await Promise.all([add(ids[0]), add(ids[1]), add(ids[2])]);
    expect(results.map(res => res.status()).sort()).toEqual([204, 403, 403]);
    expect(await watched()).toHaveLength(proWatches);
    expect((await add(ids[0], { 'X-Immo-Profile': 'someone-else' })).status()).toBe(409);
    expect((await add(randomBytes(12).toString('hex'))).status()).toBe(404);

    await accounts.updateOne({ _id }, { $set: { watching: [{ id: ids[0], price: 1, since: new Date() }] } });
    await page.goto('/account#watching');
    const section = page.locator('#watching');
    await expect(section.getByRole('link', { name: flats[0].title })).toHaveAttribute('href', '/dashboard/listings/' + ids[0]);
    // Our page hides an ad no scan found for a week, but we still follow its price.
    await db.collection('listings').updateOne({ url: flats[0].url }, { $set: { processed_at: Date.now() / 1000 - 8 * 86400 } });
    await page.reload();
    await expect(section.locator('li span')).toHaveText(flats[0].title);
    await section.getByRole('button', { name: 'Stop watching ' + flats[0].title }).click();
    await expect(section).toContainText('Open a listing and select Watch this flat');
    expect(await watched()).toEqual([]);

    // Watching belongs to an account, so a guest never sends anything.
    const guest = await browser.newPage({ baseURL });
    await guest.route('**/api/account', async route => {
      const res = await route.fetch();
      await route.fulfill({ response: res, json: { ...await res.json(), available: true } });
    });
    await guest.goto('/dashboard/listings/' + ids[1]);
    await guest.getByRole('button', { name: 'Watch this flat' }).click();
    await expect(guest.locator('.watch-listing').getByRole('link', { name: 'Sign in with Google' })).toHaveAttribute('href', '/account');
    expect((await guest.request.post('/api/account/watch', { headers: { origin: baseURL! }, data: { id: ids[0], watch: true } })).status()).toBe(409);
    await guest.close();
  } finally {
    await accounts.deleteOne({ _id });
    await seats.deleteOne({ reservation: seat });
    await client.close();
  }
});
