import { expect, test } from '@playwright/test';
import { MongoClient } from 'mongodb';
import { purchases, seedListings } from './listings-fixture';
import { proTest } from './pro-fixture';

// Nine homes for sale, so a free search always leaves some out.
seedListings(() => [...purchases(), ...purchases().slice(0, 3).map((home, i) => ({
  ...home, title: 'Extra flat ' + i, address: 'Praterstraße ' + (40 + i) + ', 1020 Wien', bezirk: '1020',
}))]);

test('a free search shows five homes in the list and on the map', async ({ page, request }) => {
  await page.goto('/dashboard');
  await expect(page.locator('.listing-card')).toHaveCount(5);
  await expect(page.getByTestId('pro-results')).toContainText('Pro shows all 9 for €19 a month');
  await expect(page.getByRole('button', { name: /Load more/ })).toHaveCount(0);

  await page.goto('/dashboard?sort=price_asc');
  await expect(page.locator('.listing-card')).toHaveCount(5);
  await expect(page.getByTestId('pro-results')).toBeVisible();

  await page.goto('/dashboard/map');
  await expect(page.getByTestId('pro-results')).toBeVisible();
  await expect(page.getByTestId('slim-listing-card')).toHaveCount(5);

  // Paging, larger pages and a made-up session do not reveal more.
  const seen = new Set<string>();
  for (const query of ['', '&offset=5', '&limit=100', '&offset=5&limit=100']) {
    for (const path of ['top', 'map']) {
      const response = await request.get('/api/listings/' + path + '?sort=price_asc' + query,
        { headers: { Cookie: 'immo_alerts=made-up; immo_session=made-up' } });
      const { listings, locked } = await response.json();
      expect(locked).toBe(true);
      for (const { _id } of listings) seen.add(_id);
    }
  }
  expect(seen.size).toBe(5);
});

test('a search with five or fewer matches has no Pro offer', async ({ page }) => {
  await page.goto('/dashboard?district=1010');
  await expect(page.locator('.listing-card')).toHaveCount(3);
  await expect(page.getByTestId('pro-results')).toHaveCount(0);
});

test('a free search applies the equity limit before choosing homes', async ({ page, request }) => {
  // Six of the nine homes need more than €60,000, including the best scored.
  const { listings, inventoryTotal } = await (await request.get('/api/listings/top?max_equity=60000')).json();
  expect(inventoryTotal).toBe(3);
  expect(listings.map((home: { price_total: number }) => home.price_total).sort()).toEqual([280000, 300000, 300000]);
  await page.goto('/dashboard?max_equity=60000');
  await expect(page.locator('.listing-card')).toHaveCount(3);
});

proTest('Pro shows every home in the list and on the map', async ({ page }) => {
  await page.goto('/dashboard');
  await expect(page.locator('.listing-card')).toHaveCount(9);
  await expect(page.getByTestId('pro-results')).toHaveCount(0);
  await page.goto('/dashboard/map');
  await expect(page.getByTestId('slim-listing-card')).toHaveCount(9);
  await expect(page.getByTestId('pro-results')).toHaveCount(0);
});

test('the live stream announces a home without its details', async ({ baseURL }) => {
  const client = await MongoClient.connect(process.env.MONGODB_URI || 'mongodb://127.0.0.1:27017/immo');
  const homes = client.db('immo').collection('listings');
  // The response starts with its first event, so keep adding homes until one is announced.
  let count = 0;
  const timer = setInterval(() => void homes.insertOne({
    url: 'https://fixture.invalid/stream-' + Date.now() + '-' + count++, title: 'Secret flat' }), 500);
  try {
    const response = await fetch(new URL('/api/listings/stream', baseURL), { signal: AbortSignal.timeout(20_000) });
    const reader = response.body!.pipeThrough(new TextDecoderStream()).getReader();
    const { value } = await reader.read();
    await reader.cancel();
    expect(value).toMatch(/"type":"new_listing","data":\{"_id":"[a-f0-9]{24}"\}/);
    expect(value).not.toContain('Secret flat');
  } finally {
    clearInterval(timer);
    await homes.deleteMany({ title: 'Secret flat' });
    await client.close();
  }
});
