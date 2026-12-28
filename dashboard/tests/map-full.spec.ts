import { test, expect } from '@playwright/test';
import { purchases, seedListings } from './listings-fixture';
import { openMap } from './map-fixture';

seedListings(purchases);

test('the map loads with its header, listing count and zoom controls, also after a reload', async ({ page }) => {
  const errors = await openMap(page);
  for (const reload of [false, true]) {
    if (reload) await page.reload();
    await expect(page.locator('h1')).toContainText('Vienna apartments');
    await expect(page.getByTestId('rail-count')).toContainText(/\d+ in view/);
    await expect(page.locator('.leaflet-control-zoom-in')).toBeVisible();
    await expect(page.locator('.leaflet-control-zoom-out')).toBeVisible();
  }
  expect(errors).toEqual([]);
});

test('map filters open from the toolbar and Escape closes them', async ({ page }) => {
  const errors = await openMap(page);
  await page.getByTestId('filters-btn').click();
  const filters = page.getByRole('dialog', { name: 'Filters' });
  await expect(filters.getByLabel('Min score')).toBeVisible();
  await expect(filters.getByRole('group', { name: 'District' })).toBeVisible();
  await expect(filters.getByLabel('Max price (€)')).toBeVisible();
  await expect(filters.getByLabel('Commute to')).toBeVisible();
  await expect(filters.getByRole('button', { name: 'Apply filters' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(filters).toBeHidden();
  expect(errors).toEqual([]);
});

test('score and district filters are applied to the search', async ({ page }) => {
  const errors = await openMap(page);
  await page.getByTestId('filters-btn').click();
  const filters = page.getByRole('dialog', { name: 'Filters' });
  await filters.getByLabel('Min score').fill('50');
  const district = filters.getByRole('group', { name: 'District' });
  await district.locator('summary').click();
  await expect(district.getByRole('checkbox')).toHaveCount(24);
  await district.getByRole('checkbox', { name: '2. Leopoldstadt', exact: true }).check();
  await expect(district.locator('summary')).toHaveText('2. Leopoldstadt');
  await filters.getByRole('button', { name: 'Apply filters' }).click();
  await expect(page).toHaveURL(/district=1020/);
  await expect(page).toHaveURL(/min_score=50/);
  expect(errors).toEqual([]);
});

test('a search without results says so', async ({ page }) => {
  await page.route('**/api/listings/map?*', route => route.fulfill({ json: { listings: [] } }));
  await page.goto('/dashboard/map?sort=score_desc');
  await expect(page.getByText('No listings match your filters.')).toBeVisible();
  await expect(page.locator('.leaflet-container')).toHaveCount(0);
});

test('changing the sort order searches again', async ({ page }) => {
  const errors = await openMap(page);
  const search = page.waitForRequest(req => req.url().includes('/api/listings/map?') && req.url().includes('sort=price_asc'));
  await page.getByLabel('Sort').selectOption('price_asc');
  await search;
  await expect(page.getByLabel('Sort')).toHaveValue('price_asc');
  await expect(page.getByTestId('slim-listing-card').first()).toContainText('Fixture flat 4');
  expect(errors).toEqual([]);
});

test('the listing rail scrolls when it holds more homes than fit', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 480 });
  const errors = await openMap(page);
  const rail = page.locator('.map-scroll');
  await expect(rail).toBeVisible();
  expect(await rail.evaluate(element => { element.scrollTop = 200; return element.scrollTop; })).toBe(200);
  expect(errors).toEqual([]);
});

test.describe('on a phone', () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test('the strip has a listing count and opens filters', async ({ page }) => {
    const errors = await openMap(page);
    await expect(page.getByTestId('compact-listings-strip')).toContainText(/\d+ listing/);
    await page.getByRole('button', { name: 'Open filters' }).click();
    await expect(page.getByRole('dialog')).toBeVisible();
    expect(errors).toEqual([]);
  });
});
