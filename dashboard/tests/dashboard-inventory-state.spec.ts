import { test, expect } from '@playwright/test';

test('empty purchase inventory explains the state and links to co-op inventory', async ({ page }) => {
  await page.route('**/api/listings/top**', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ listings: [], total: 0 }),
    });
  });

  await page.goto('/dashboard');

  await expect(page.getByTestId('dashboard-empty')).toBeVisible();
  await expect(page.getByRole('heading', { name: 'No active purchase listings' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Browse co-op flats' })).toHaveAttribute('href', '/coop');
  await expect(page.getByText('No listings found.')).toHaveCount(0);
});

test('listing API failure shows retry state instead of empty inventory state', async ({ page }) => {
  await page.route('**/api/listings/top**', async (route) => {
    await route.fulfill({
      status: 503,
      contentType: 'application/json',
      body: JSON.stringify({ error: 'Database unavailable' }),
    });
  });

  await page.goto('/dashboard');

  await expect(page.getByTestId('dashboard-error')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Retry loading listings' })).toBeVisible();
  await expect(page.getByTestId('dashboard-empty')).toHaveCount(0);
});

test('a permission error is shown immediately without retrying', async ({ page }) => {
  let attempts = 0;
  await page.route('**/api/listings/top**', route => {
    attempts++;
    return route.fulfill({ status: 403, json: { error: 'Forbidden' } });
  });
  await page.goto('/dashboard');
  await expect(page.getByTestId('dashboard-error')).toBeVisible();
  expect(attempts).toBe(1);
});

test('a connection drop retries the current search and stops after the second failure', async ({ page }) => {
  let attempts = 0;
  await page.route('**/api/listings/top**', route => {
    attempts++;
    return route.abort('connectionreset');
  });
  await page.goto('/dashboard?district=1020&min_rooms=3&max_price=500000');
  await expect(page.getByTestId('dashboard-error')).toBeVisible();
  expect(attempts).toBe(2);
  await page.unroute('**/api/listings/top**');
  await page.route('**/api/listings/top**', route => route.fulfill({ json: { listings: [] } }));
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await expect(page.getByTestId('dashboard-empty')).toBeVisible();
});
