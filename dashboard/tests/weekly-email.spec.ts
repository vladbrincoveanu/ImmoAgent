import { test, expect } from '@playwright/test';
import { MongoClient } from 'mongodb';
import { createHash, randomBytes } from 'node:crypto';
import { queueWeeklyMails } from '../lib/weekly-homes';
import { purchases, seedListings } from './listings-fixture';

const digest = (token: string) => createHash('sha256').update(token).digest('hex');
const now = Date.now() / 1000;

seedListings(() => [1, 2, 3, 4].map(n => ({ ...purchases()[0], title: 'Weekly flat ' + n, address: `Gudrunstraße ${100 + n * 10}, 1100 Wien`, bezirk: '1100',
  url: 'https://fixture.invalid/weekly/' + n, property_id: 'weekly-' + n, area_m2: 60 + n * 5, price_total: 300000 + n * 9000,
  coordinates: undefined, coordinate_source: undefined, processed_at: now, first_scraped_at: now - 60 })));

test('the weekly email starts in the account, sends three saved-search homes once and stops from its links', async ({ page, request, baseURL }) => {
  const client = await MongoClient.connect(process.env.MONGODB_URI || 'mongodb://127.0.0.1:27017/immo');
  const db = client.db('immo');
  const accounts = db.collection<{ _id: string; weekly?: any }>('web_accounts');
  const _id = 'acct_' + digest(randomBytes(32).toString('hex'));
  const token = randomBytes(32).toString('base64url');
  const weekly = async () => (await accounts.findOne({ _id }))?.weekly;
  const thursday = new Date();
  thursday.setUTCHours(12, 0, 0, 0);
  thursday.setUTCDate(thursday.getUTCDate() + (11 - thursday.getUTCDay()) % 7);
  try {
    await db.collection('web_accounts').insertOne({ _id: _id as never, name: 'Anna', email: 'anna@example.invalid', created_at: new Date(),
      last_sign_in: new Date(), sessions: [{ digest: digest(token), expires: new Date(Date.now() + 300000) }] });
    await db.collection('saved_searches').insertOne({ user_id: _id, name: 'Favoriten flat', params: { type: 'apartment', district: '1100' }, created_at: new Date() });
    await page.context().addCookies([{ name: 'immo_session', value: token, url: baseURL! }]);

    await page.goto('/account');
    expect(await queueWeeklyMails(db, thursday)).toBe(0);
    await page.getByRole('button', { name: 'Turn on weekly email' }).click();
    await expect(page.getByRole('button', { name: 'Turn off weekly email' })).toBeVisible();
    expect(await queueWeeklyMails(db, thursday)).toBe(1);
    expect(await queueWeeklyMails(db, thursday)).toBe(0);
    const { mail } = await weekly();
    expect(mail.to).toBe('anna@example.invalid');
    expect(mail.text).toContain('FAVORITEN FLAT');
    const links: string[] = [...new Set<string>(mail.html.match(/\/dashboard\/listings\/[a-f0-9]{24}/g))];
    expect(links).toHaveLength(3);
    await page.goto(links[0]);
    await expect(page.getByRole('heading', { name: /Weekly flat/ }).first()).toBeVisible();

    // Opening the link changes nothing. The button on the page does.
    const stop = new URL(mail.unsubscribe);
    const opened = await request.get(stop.pathname + stop.search, { maxRedirects: 0 });
    expect(await weekly()).toBeTruthy();
    const target = new URL(opened.headers().location);
    await page.goto(target.pathname + target.hash);
    await page.getByRole('button', { name: 'Unsubscribe' }).click();
    await expect(page.getByRole('status')).toContainText('unsubscribed');
    expect(await weekly()).toBeUndefined();

    // Mail apps post to the same address without a session or an origin.
    await accounts.updateOne({ _id }, { $set: { weekly: { start: new Date(), stop: [digest(stop.searchParams.get('stop')!)] } } });
    expect((await request.post(stop.pathname + stop.search, { form: { 'List-Unsubscribe': 'One-Click' } })).status()).toBe(200);
    expect(await weekly()).toBeUndefined();
  } finally {
    await accounts.deleteOne({ _id });
    await db.collection('saved_searches').deleteMany({ user_id: _id });
    await client.close();
  }
});
