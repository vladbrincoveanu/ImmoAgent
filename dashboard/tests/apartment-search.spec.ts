import { test, expect } from '@playwright/test';

test('purchase search opens the dashboard with the selected district and price', async ({ page }) => {
  await page.goto('/');
  const search = page.getByRole('search');
  await expect(search.getByLabel('District').locator('option')).toHaveCount(24);
  await search.getByLabel('District').selectOption('1020');
  await search.getByLabel('Max price').selectOption('350000');
  await search.getByRole('button', { name: 'Search listings' }).click();
  await expect(page).toHaveURL(/\/dashboard\?district=1020&max_price=350000$/);
  await expect(page.getByLabel('District', { exact: true })).toHaveValue('1020');
  await expect(page.getByLabel('Max price (€)')).toHaveValue('350000');
  await expect(page.getByTestId('open-map')).toHaveAttribute('href', '/dashboard/map?district=1020&max_price=350000');
  const nav = page.getByRole('navigation', { name: 'Main' });
  await nav.getByRole('link', { name: 'Map' }).click();
  await expect(page).toHaveURL(/\/dashboard\/map\?district=1020&max_price=350000$/);
  await nav.getByRole('link', { name: 'Listings' }).click();
  await expect(page).toHaveURL(/\/dashboard\?district=1020&max_price=350000$/);
});

test('co-op search uses monthly rent, preserving a district even with no matches', async ({ page }) => {
  await page.goto('/');
  const search = page.getByRole('search');
  await search.getByLabel('District').selectOption('1040');
  await search.getByLabel('Looking to').selectOption('rent');
  await expect(search.getByLabel('Max price')).toHaveCount(0);
  await search.getByLabel('Monthly rent').selectOption('750-999');
  await search.getByRole('button').click();
  await expect(page).toHaveURL(/\/coop\?bezirk=1040&rent=750-999$/);
  await expect(page.getByTestId('filter-bezirk')).toHaveValue('1040');
  await expect(page.getByTestId('filter-rent-750-999').locator('input')).toBeChecked();
});

test('mobile menu closes with Escape and filters apply as one search', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/');
  const trigger = page.getByRole('button', { name: 'Open menu' });
  await trigger.click();
  await expect(page.getByRole('navigation', { name: 'Main' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(trigger).toBeFocused();
  await trigger.click();
  await page.getByRole('link', { name: 'Listings', exact: true }).click();
  await page.getByRole('button', { name: 'Open filters' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('District', { exact: true }).fill('07');
  await dialog.getByLabel('Max price (€)').fill('450000');
  await dialog.getByLabel('Buyer profile').selectOption('budget_buyer');
  await dialog.getByRole('button', { name: 'Apply filters' }).click();
  await expect(page).toHaveURL(/district=07.*max_price=450000.*profile=budget_buyer/);
  await expect(dialog).toHaveCount(0);
});

test('landing fits small phones, tablets and desktops and preserves alert confirmations', async ({ page }) => {
  await page.goto('/?confirmed=ok');
  await expect(page.getByText(/Alert confirmed/)).toBeVisible();
  for (const width of [320, 390, 768, 820, 1024, 1440]) {
    await page.setViewportSize({ width, height: 800 });
    await expect(page.getByRole('button', { name: 'Search listings' })).toBeInViewport();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
  }
});

test('map distinguishes fetch failures from a search with no results and retries', async ({ page }) => {
  let failed = false;
  await page.route('**/api/listings/map?*', route => {
    if (failed) return route.fulfill({ json: { listings: [] } });
    failed = true;
    return route.fulfill({ status: 503, json: { error: 'Database unavailable' } });
  });
  await page.goto('/dashboard/map');
  await expect(page.getByText('Couldn’t load listings.')).toBeVisible();
  await page.getByRole('button', { name: 'Try again' }).click();
  await expect(page.getByText('No listings match your filters.')).toBeVisible();
});

test('listing, map, co-op and alert controls fit narrow screens', async ({ page }) => {
  for (const route of ['/dashboard', '/dashboard/map', '/coop', '/coop/private', '/alerts']) {
    await page.goto(route);
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    for (const width of [320, 390, 768]) {
      await page.setViewportSize({ width, height: 800 });
      await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth),
        { message: route + ' at ' + width }).toBe(width);
    }
  }
});

test('browser history restores the selected filters', async ({ page }) => {
  await page.goto('/dashboard?district=1090');
  await page.getByLabel('Buyer profile').selectOption('budget_buyer');
  await expect(page).toHaveURL(/district=1090&profile=budget_buyer/);
  await page.goBack();
  await expect(page.getByLabel('Buyer profile')).toHaveValue('default');
  await expect(page.getByLabel('District', { exact: true })).toHaveValue('1090');
  await page.goForward();
  await expect(page.getByLabel('Buyer profile')).toHaveValue('budget_buyer');
});
