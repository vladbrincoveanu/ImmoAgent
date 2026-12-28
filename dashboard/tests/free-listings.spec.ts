import { expect, test } from '@playwright/test';
import { MongoClient } from 'mongodb';
import { purchases, seedListings } from './listings-fixture';
import { freeListings } from '../lib/site';
import { proTest } from './pro-fixture';

// Four more homes than a free search shows. The best scored ones need the most equity, and one is far from the centre.
const total = freeListings + 4;
seedListings(() => {
  const homes = purchases();
  return [...homes, ...Array.from({ length: total - homes.length }, (_, i) => ({
    ...homes[4], url: 'https://fixture.invalid/extra/' + i, title: 'Extra flat ' + i, score: 90,
    address: 'Praterstraße ' + (40 + i) + ', 1020 Wien', price_total: 500000 + i * 1000, estimated_equity_eur: 100000,
    ...(!i && { address: '1230 Wien', bezirk: '1230', coordinate_source: 'district' }),
  }))];
});

test('a free search shows only the top homes in the list and on the map', async ({ page, request }) => {
  await page.goto('/dashboard');
  await expect(page.locator('.listing-card')).toHaveCount(freeListings);
  await expect(page.locator('.search-title').getByRole('status')).toContainText(`Top ${freeListings} of ${total}`);
  await expect(page.getByRole('link', { name: 'See all with Pro' })).toBeVisible();
  await expect(page.getByTestId('pro-results')).toContainText(`Pro shows all ${total} for €19 a month`);
  await expect(page.getByRole('button', { name: /Load more/ })).toHaveCount(0);

  await page.goto('/dashboard?sort=price_asc');
  await expect(page.locator('.listing-card')).toHaveCount(freeListings);
  await expect(page.getByTestId('pro-results')).toBeVisible();

  await page.goto('/dashboard/map');
  await expect(page.getByTestId('pro-results')).toBeVisible();
  // The cards follow the visible area, so this also checks that the map opens on all of them.
  await expect(page.getByTestId('slim-listing-card')).toHaveCount(freeListings);

  // Paging, larger pages and a made-up session do not reveal more.
  const seen = new Set<string>();
  for (const query of ['', '&offset=20', '&limit=100', '&offset=20&limit=100']) {
    for (const path of ['top', 'map']) {
      const response = await request.get('/api/listings/' + path + '?sort=price_asc' + query,
        { headers: { Cookie: 'immo_alerts=made-up; immo_session=made-up' } });
      const { listings, locked } = await response.json();
      expect(locked).toBe(true);
      for (const { _id } of listings) seen.add(_id);
    }
  }
  expect(seen.size).toBe(freeListings);
});

test('a search that shows every match has no Pro offer', async ({ page }) => {
  await page.goto('/dashboard?district=1010');
  await expect(page.locator('.listing-card')).toHaveCount(3);
  await expect(page.locator('.search-title').getByRole('status')).toContainText('3 listings');
  await expect(page.getByTestId('pro-results')).toHaveCount(0);
});

test('the Market tab shows every visitor the current district prices', async ({ page }) => {
  await page.goto('/dashboard/taken?district=1020');
  const prices = page.getByRole('region', { name: 'Median asking price per m² by district' });
  await expect(prices.getByRole('listitem')).toHaveCount(23);
  await expect(prices.getByRole('listitem').filter({ hasText: 'Leopoldstadt' })).toContainText(/€[4-9],\d{3}/);
  await expect(prices.getByRole('listitem').filter({ hasText: 'Innere Stadt' })).toContainText('Under 5 ads');
  await expect(page.locator('main input')).toHaveCount(0);
  await expect(page.getByRole('link', { name: 'Already have Pro? Sign in' })).toHaveAttribute('href', '/mcp/account?district=1020#market');
  await prices.getByRole('link', { name: /Leopoldstadt/ }).click();
  await expect(page).toHaveURL(/\/dashboard\?district=1020$/);
});

// The default cap includes fees. Bank estimate mode caps the estimated down payment alone.
for (const query of ['max_equity=64573', 'ltv=auto&max_equity=60000']) {
  test('a free search applies the limit before choosing homes for ' + query, async ({ page, request }) => {
    const { listings, inventoryTotal } = await (await request.get('/api/listings/top?' + query)).json();
    expect(inventoryTotal).toBe(2);
    expect(listings.map((home: { price_total: number }) => home.price_total).sort()).toEqual([280000, 300000]);
    await page.goto('/dashboard?' + query);
    await expect(page.locator('.listing-card')).toHaveCount(2);
  });
}

proTest('Pro shows every home in the list and on the map', async ({ page }) => {
  await page.goto('/dashboard');
  await expect(page.locator('.listing-card')).toHaveCount(total);
  await expect(page.getByTestId('pro-results')).toHaveCount(0);
  await page.goto('/dashboard/map');
  // The full list opens on the centre, which leaves the outer home out of view.
  await expect(page.getByTestId('slim-listing-card')).toHaveCount(total - 1);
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
