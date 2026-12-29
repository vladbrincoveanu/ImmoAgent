import { expect, test } from '@playwright/test';
import { MongoClient } from 'mongodb';
import { purchases, seedListings } from './listings-fixture';

const homes = purchases();
seedListings(() => homes);
const gone = 'ffffffffffffffffffffffff';

test('a long shortlist loads in groups and tells a failed group from a withdrawn ad', async ({ page, request }) => {
  const client = await MongoClient.connect(process.env.MONGODB_URI || 'mongodb://127.0.0.1:27017/immo');
  const ids = await client.db('immo').collection('listings').find({ url: { $in: homes.map(home => home.url) } })
    .map(row => String(row._id)).toArray().finally(() => client.close());
  const others = Array.from({ length: 24 }, (_, i) => i.toString(16).padStart(24, 'a'));
  const saved = [ids[0], ...others, ids[1], gone];
  await page.addInitScript(list => {
    if (!localStorage.getItem('immo-buyer-list')) localStorage.setItem('immo-buyer-list', JSON.stringify({ saved: list, hidden: [], notes: {} }));
  }, saved);
  const asked: string[] = [];
  page.on('request', sent => { if (sent.url().includes('/api/listings/')) asked.push(sent.url()); });
  const cards = page.getByRole('article');

  await page.goto('/dashboard/shortlist');
  await expect(cards).toHaveCount(27);
  await expect(cards.first().getByRole('link')).toHaveAttribute('href', '/dashboard/listings/' + ids[0]);
  await expect(cards.nth(25).getByRole('link')).toHaveAttribute('href', '/dashboard/listings/' + ids[1]);
  await expect(page.getByText('Ad no longer available')).toHaveCount(25);
  expect(asked).toHaveLength(2);

  // Removing a home asks for nothing.
  await cards.nth(1).getByRole('button', { name: 'Shortlisted' }).click();
  await expect(cards).toHaveCount(26);
  expect(asked).toHaveLength(2);

  await page.route('**/api/listings/saved?*', (route, sent) => sent.url().includes(ids[1]) ? route.abort() : route.continue());
  await page.reload();
  await expect(cards.first()).toContainText('We could not check whether this ad is still available.');
  await cards.first().getByRole('button', { name: 'Try again' }).click();
  await expect(cards.first().getByRole('link')).toBeVisible();

  for (const bad of ['', 'x', [...others, ids[0], gone].join(',')]) {
    expect((await request.get('/api/listings/saved?ids=' + bad)).status()).toBe(400);
  }
});
