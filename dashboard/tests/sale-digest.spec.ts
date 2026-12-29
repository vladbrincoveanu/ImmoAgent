import { test, expect } from '@playwright/test';
import { MongoClient, ObjectId } from 'mongodb';
import { queueDigest } from '../lib/sale-digest';
import { purchases, seedListings } from './listings-fixture';

const houseUrl = 'https://fixture.invalid/digest-house/';
const now = Date.now() / 1000;

// Two flats fit the search. Each other flat breaks exactly one of its filters.
seedListings(() => {
  const [base] = purchases();
  const flat = (n: number, address: string, extra = {}) => ({ ...base, title: 'Digest flat ' + n, address, bezirk: address.match(/1\d\d0/)![0],
    url: 'https://fixture.invalid/digest/' + n, property_id: 'digest-' + n, area_m2: 60 + n, price_total: 300000 + n * 1000, lift_present: true,
    coordinates: undefined, coordinate_source: undefined, processed_at: now, first_scraped_at: now - 60, ...extra });
  return [
    flat(1, 'Praterstraße 30, 1020 Wien'),
    flat(2, 'Gudrunstraße 120, 1100 Wien'),
    flat(3, 'Schottengasse 1, 1010 Wien'),
    flat(4, 'Gudrunstraße 122, 1100 Wien', { price_total: 600000 }),
    flat(5, 'Gudrunstraße 124, 1100 Wien', { rooms: 2 }),
    flat(6, 'Gudrunstraße 126, 1100 Wien', { lift_present: false }),
    flat(7, 'Laaer-Berg-Straße 200, 1100 Wien'),
  ];
});

test('the emailed search link opens the homes that the saved search matched', async ({ page, request }) => {
  const client = await MongoClient.connect(process.env.MONGODB_URI || 'mongodb://127.0.0.1:27017/immo');
  const db = client.db('immo');
  const saved = db.collection('saved_searches');
  const houses = db.collection<{ _id: string }>('vienna_houses');
  const ids: ObjectId[] = [];
  const open = async (params: Record<string, string>) => {
    const _id = new ObjectId();
    ids.push(_id);
    const row = { _id, name: 'Digest', params, sale: { email: 'buyer@example.invalid', start: new Date(Date.now() - 3 * 86400000) } };
    await saved.insertOne(row);
    expect(await queueDigest(db, row, new Date())).toBe(true);
    const { text } = (await saved.findOne({ _id }))!.sale.mail;
    const url = new URL(text.match(/^Open this search\n(\S+)$/m)[1]);
    expect(url.href).not.toContain('invalid');
    await page.goto(url.pathname + url.search);
    return text;
  };
  try {
    await houses.insertMany([1, 2].map(n => ({ _id: houseUrl + n, url: houseUrl + n, source: 'wohnnet', title: 'Digest house ' + n,
      postcode: '1100', price_total: n * 400000, area_m2: 140, rooms: 5, processed_at: now, first_scraped_at: now - 60 })));
    await request.get('/api/listings/top?refresh=1');

    const text = await open({ type: 'apartment', district: '1020,buyer@example.invalid,1100', max_price: '450000',
      min_rooms: '3', lift: 'true', max_ubahn_walk: '10' });
    expect(text.match(/dashboard\/listings\//g)).toHaveLength(2);
    // The closest alternatives to an empty result are cards too, so check the number of exact matches.
    await expect(page.locator('.result-count')).toContainText('2 listings');
    await expect(page.locator('.listing-card')).toHaveCount(2);
    for (const price of ['€301,000', '€302,000']) await expect(page.locator('.listing-card').filter({ hasText: price })).toHaveCount(1);

    // Matching ignores zero limits, so the flat above the district median stays too.
    const unlimited = await open({ type: 'apartment', district: '1100', max_price: '0', below_avg_pct: '0', min_rooms: '3', lift: 'true' });
    expect(unlimited.match(/dashboard\/listings\//g)).toHaveLength(3);
    await expect(page.locator('.result-count')).toContainText('3 listings');
    await expect(page.locator('.listing-card')).toHaveCount(3);
    await expect(page.locator('.listing-card').filter({ hasText: '€600,000' })).toHaveCount(1);

    expect(await open({ type: 'house', district: '1100', max_price: '450000', min_score: '40synthetic' })).toContain(houseUrl + 1);
    await expect(page.getByRole('article')).toHaveCount(1);
    await expect(page.getByRole('article')).toContainText('€400,000');
  } finally {
    await saved.deleteMany({ _id: { $in: ids } });
    await houses.deleteMany({ _id: { $regex: '^' + houseUrl } });
    await client.close();
  }
});
