import { expect, test } from '@playwright/test';
import { MongoClient } from 'mongodb';
import { freeListings } from '../lib/site';
import { purchases, seedListings } from './listings-fixture';

const days = (n: number) => Math.floor(Date.now() / 1000) - n * 86400;
const [scored, , , , , unlocated] = purchases();
const url = (name: string) => 'https://fixture.invalid/newest/' + name;
const older = freeListings + 5;
const returning = 'Returning house with a garden and a double garage';

seedListings(() => [
  // Verified doors near the U-Bahn outscore the new flat, whose ad names no street.
  ...Array.from({ length: older }, (_, i) => ({ ...scored, title: 'Older flat ' + i, url: url('older-' + i),
    address: `Schottengasse ${i + 1}, 1010 Wien`, coordinates: undefined, coordinate_source: undefined,
    first_scraped_at: days(12 + i % 3), processed_at: days(0) })),
  { ...unlocated, title: 'New flat', url: url('new'), first_scraped_at: days(1), processed_at: days(0) },
  // The audit case: shown as two days old while an earlier ad for the same door had a price on 15 October.
  { ...unlocated, title: 'Relisted flat', url: url('relisted'), address: 'Taborstraße 20/4, 1020 Wien', price_total: 390000,
    purchase_description: 'Ruhige Wohnung, Top 4.', first_scraped_at: days(2), processed_at: days(0) },
  { ...unlocated, title: 'Altbau mit Balkon', url: url('withdrawn'), address: 'Taborstraße 20, 1020 Wien', price_total: 350000,
    purchase_description: 'Sanierter Altbau.\nDie Wohnung Top 4 liegt im 3. Stock.', first_scraped_at: days(40),
    price_history: [{ price_total: 420000, recorded_at: new Date('2026-10-15T10:00:00Z') }],
    listing_status: 'taken', url_is_valid: false, processed_at: days(30) },
]);

const client = new MongoClient(process.env.MONGODB_URI || 'mongodb://127.0.0.1:27017/immo');
const houses = () => client.db('immo').collection<{ _id: string }>('vienna_houses');
const house = (name: string, extra: object) => ({ _id: url(name), url: url(name), source: 'wohnnet', title: name, postcode: '1210',
  price_total: 700000, area_m2: 140, rooms: 5, processed_at: days(0), ...extra });
test.beforeAll(async ({ request }) => {
  await client.connect();
  await houses().insertMany([house('New house', { first_scraped_at: days(0) }),
    house('returning', { title: returning, price_total: 650000, first_scraped_at: days(1) }),
    house('returned', { title: returning, price_total: 690000, first_scraped_at: days(50), processed_at: days(20) })]);
  await request.get('/api/listings/top?refresh=1');
});
test.afterAll(async () => {
  await houses().deleteMany({ _id: { $regex: '^' + url('') } });
  await client.close();
});

test('newest first puts a low-scoring new home on the free page and never lists an older home above a newer one', async ({ page, request }) => {
  const search = async (query: string) => (await (await request.get('/api/listings/top?' + query)).json());
  const titles = (result: { listings: { title: string }[] }) => result.listings.map(row => row.title);
  const best = await search('sort=score_desc');
  expect(best.listings).toHaveLength(freeListings);
  expect(titles(best)).not.toContain('New flat');
  expect(titles(await search('sort=date_desc'))[0]).toBe('New flat');

  const [relisted] = (await search('sort=date_desc&district=1020&max_price=395000')).listings;
  expect(relisted).toMatchObject({ title: 'Relisted flat', price_total: 390000,
    first_scraped_at: Date.parse('2026-10-15T10:00:00Z') / 1000 });

  await page.goto('/dashboard?sort=date_desc');
  const cards = page.getByRole('article');
  await expect(cards).toHaveCount(freeListings);
  await expect(cards.nth(0)).toContainText('New house');
  await expect(cards.nth(1)).toContainText('New flat');
  await expect(cards.filter({ hasText: /Relisted flat|Returning house/ })).toHaveCount(0);
  const badges = page.getByTestId('time-on-market-badge');
  await expect(badges).toHaveCount(freeListings);
  await expect(badges.nth(0)).toHaveText(/Seen here since \d{1,2} \w+ \d{4}/);
  const ages = await badges.evaluateAll(nodes => nodes.map(node => Number(node.getAttribute('data-days'))));
  expect(ages).toEqual([...ages].sort((a, b) => a - b));

  // The home's own page gives the same date as the list.
  await page.goto('/dashboard/listings/' + relisted._id);
  await expect(page.locator('dt', { hasText: 'Seen here since' }).locator('xpath=following-sibling::dd[1]')).toHaveText(['15 Oct 2026', '15 Oct 2026']);
});
