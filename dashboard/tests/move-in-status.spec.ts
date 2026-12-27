import { test, expect } from '@playwright/test';
import { MongoClient, ObjectId } from 'mongodb';
import { seedListings, purchases } from './listings-fixture';
import { queueDigest } from '../lib/sale-digest';

// Synthetic ads with the wording found in the five December 2026 audit cases, plus a blank repost.
seedListings(() => {
  const [base] = purchases();
  const ad = (n: number, title: string, purchase_description: string, extra = {}) => ({ ...base, title, purchase_description,
    url: 'https://fixture.invalid/move-in/' + n, address: `Gudrunstraße ${100 + n}, 1100 Wien`, bezirk: '1100',
    property_id: 'move-in-' + n, first_scraped_at: Date.now() / 1000 - 60, price_history: [], ...extra });
  return [
    ad(1, 'Open tenancy', 'Die Wohnungen werden unbefristet vermietet verkauft.'),
    ad(2, 'Rent only', 'Monatliche Nettomiete: € 61,99'),
    ad(3, 'Ground lease', 'Baurechtsgeber ist die Stadt Wien.'),
    ad(4, 'New build', 'Geplante Fertigstellung: 4. Quartal 2028', { available_from: 'Q4' }),
    ad(5, 'Mobile home', 'Eine Hauptwohnsitzmeldung ist hier leider nicht möglich.'),
    ad(6, 'Blank repost', '', { processed_at: Date.now() / 1000 }),
    ad(6, 'Older copy', 'Vermietet bis 30.06.2028. Superädifikat.', { url: 'https://fixture.invalid/move-in/6b',
      source_enum: 'findmyhome', processed_at: Date.now() / 1000 - 3600 }),
    ad(7, 'Vacant', 'Bestandsfrei'),
    ad(8, 'Silent', 'Schöner Altbau'),
  ];
});

const shown = { 'New build': 'Planned handover · Q4 2028', Vacant: 'Advertised vacant', Silent: 'Move-in status not stated' };
const optIn = '&include_indefinitely_rented=true&include_leasehold=true';
const all = { ...shown, 'Open tenancy': 'Let without an end date', 'Rent only': 'Let · end date not stated',
  'Ground lease': 'Leased land · Move-in status not stated', 'Blank repost': 'Leased land · Let until 30.06.2028' };

test('states who can move in on every list card, map card, detail page and sale alert', async ({ page, request }) => {
  const search = 'type=apartment&district=1100';
  const client = await MongoClient.connect(process.env.MONGODB_URI || 'mongodb://127.0.0.1:27017/immo');
  const db = client.db('immo');
  const saved = db.collection('saved_searches');
  const ids: ObjectId[] = [];
  try {
    for (const [extra, expected] of [['', shown], [optIn, all]] as const) {
      const titles = Object.keys(expected).sort();
      const { listings, inventoryTotal } = await (await request.get('/api/listings/top?' + search + extra)).json();
      expect(inventoryTotal).toBe(titles.length);
      expect(listings.map((row: { title: string }) => row.title).sort()).toEqual(titles);

      await page.goto('/dashboard?' + search + extra);
      const cards = page.locator('.listing-card');
      await expect(cards).toHaveCount(titles.length);
      await page.goto('/dashboard/map?' + search + extra);
      const pins = page.getByTestId('slim-listing-card');
      await expect(pins).toHaveCount(titles.length);
      for (const [title, status] of Object.entries(expected)) {
        await expect(pins.filter({ hasText: title }).getByTestId('move-in')).toHaveText(status);
      }
      await page.goto('/dashboard?' + search + extra);
      for (const [title, status] of Object.entries(expected)) {
        await expect(cards.filter({ hasText: title }).getByTestId('move-in')).toHaveText(status);
      }

      const _id = new ObjectId();
      ids.push(_id);
      const row = { _id, name: 'Move-in', params: Object.fromEntries(new URLSearchParams(search + extra)),
        sale: { email: 'buyer@example.invalid', start: new Date(Date.now() - 3 * 86400000) } };
      await saved.insertOne(row);
      expect(await queueDigest(db, row, new Date())).toBe(true);
      const { text } = (await saved.findOne({ _id }))!.sale.mail;
      expect(text.match(/dashboard\/listings\//g)).toHaveLength(titles.length);
      for (const status of Object.values(expected)) expect(text).toContain(status);
    }

    // Direct links stay open and keep the warning, including on the blank copy.
    const homes = db.collection('listings');
    for (const [title, status] of Object.entries({ ...all, 'Mobile home': 'No full-time residence · Move-in status not stated' })) {
      const { _id } = (await homes.findOne({ title, bezirk: '1100' }))!;
      const detail = await (await request.get('/api/listings/' + _id)).json();
      if (!(title in shown)) expect(detail.ranking.value.points).toBeNull();
      await page.goto('/dashboard/listings/' + _id);
      await expect(page.getByLabel('Listing overview').getByText(status, { exact: true })).toBeVisible();
    }
  } finally {
    await saved.deleteMany({ _id: { $in: ids } });
    await client.close();
  }
});
