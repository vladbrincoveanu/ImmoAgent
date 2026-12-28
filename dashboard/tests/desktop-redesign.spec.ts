import { test, expect } from '@playwright/test';
import { purchases, seedListings } from './listings-fixture';

seedListings(purchases);

test('ListingRail sizes to the viewport with count + sort header', async ({ page }) => {
  await page.goto('/dashboard/map');
  const rail = page.locator('[data-testid="listing-rail"]');
  await expect(rail).toBeVisible();
  const box = await rail.boundingBox();
  expect(box).not.toBeNull();
  expect(box!.width).toBeCloseTo(page.viewportSize()!.width * 0.32, 0);
  await expect(rail.locator('[data-testid="rail-count"]')).toContainText(/\d+ in view/);
  await expect(rail.locator('[data-testid="rail-sort"]')).toBeVisible();
});

test('Shared header shows Immo-Wien once above map controls', async ({ page }) => {
  await page.goto('/dashboard/map');
  const top = page.locator('[data-testid="map-top-bar"]');
  await expect(top).toBeVisible();
  const box = await top.boundingBox();
  expect(box?.height).toBe(69);
  await expect(page.getByRole('link', { name: 'Immo-Wien' })).toBeVisible();
  await expect(top.getByRole('heading', { name: 'Vienna apartments' })).toBeVisible();
  await expect(top.locator('[data-testid="filters-btn"]')).toBeVisible();
  await expect(top.locator('[data-testid="layers-btn"]')).toBeVisible();
});

test('the filter drawer opens on Filters click, Apply sets the badge and closes it', async ({ page }) => {
  await page.goto('/dashboard/map');
  await page.locator('[data-testid="filters-btn"]').click();
  const pop = page.getByRole('dialog', { name: 'Filters' });
  await expect(pop).toBeVisible();
  await pop.getByLabel('Min score').fill('25');
  await pop.getByRole('button', { name: 'Apply filters' }).click();
  await expect(pop).toBeHidden();
  await expect(page.locator('[data-testid="filter-count-badge"]')).toHaveText('1');
});

test('MapLayersPopover toggles U-Bahn + Schools; default state has only Listings on', async ({ page }) => {
  await page.goto('/dashboard/map');
  await page.getByTestId('layers-btn').click();
  const pop = page.getByTestId('layers-popover');
  await expect(pop).toBeVisible();
  const row = (key: string) => pop.getByTestId('layer-row-' + key);
  await expect(row('listings')).toContainText('Listings');
  await expect(row('listings')).toHaveAttribute('aria-pressed', 'true');
  await expect(row('heatmap')).toHaveAttribute('aria-pressed', 'false');
  for (const [key, name] of [['stations', 'U-Bahn'], ['schools', 'School']]) {
    await expect(row(key)).toContainText(name);
    await expect(row(key)).toHaveAttribute('aria-pressed', 'false');
    await pop.getByTestId('layer-toggle-' + key).click();
    await expect(row(key)).toHaveAttribute('aria-pressed', 'true');
  }
  await page.locator('body').click({ position: { x: 10, y: 10 } });
  await expect(pop).toBeHidden();
});

test('T7: price pins use charcoal by default, red when selected, no tier-style variations', async ({ page }) => {
  await page.goto('/dashboard/map');
  const pins = page.locator('.leaflet-marker-icon > div');
  await expect(pins.first()).toBeVisible();
  for (const pin of await pins.all()) await expect(pin).toHaveCSS('background-color', 'rgb(23, 23, 22)');

  const first = page.locator('.leaflet-marker-icon').first();
  await first.click();
  await expect(first.locator('div').first()).toHaveCSS('background-color', 'rgb(217, 43, 33)');
});

test('T8: SelectedCard opens at bottom-left 320px wide with fact chips and View listing CTA', async ({ page }) => {
  await page.goto('/dashboard/map');
  await page.locator('.leaflet-marker-icon').first().click();
  const card = page.locator('[data-testid="selected-card"]');
  await expect(card).toBeVisible();
  const box = await card.boundingBox();
  expect(box).not.toBeNull();
  expect(box?.width).toBe(320);
  const map = await page.locator('#map').boundingBox();
  expect(box!.x - map!.x).toBeGreaterThanOrEqual(0);
  expect(box!.x - map!.x).toBeLessThan(50);
  expect(box!.y + box!.height).toBeCloseTo(map!.y + map!.height - 20, 0);
  await expect(card.locator('img')).toBeVisible();
  await expect(card.locator('[data-testid="fact-m2"]')).toBeVisible();
  await expect(card.locator('[data-testid="fact-eur-m2"]')).toBeVisible();
  await expect(card.locator('[data-testid="fact-score"]')).toBeVisible();
  await expect(card.locator('[data-testid="view-listing-cta"]')).toBeVisible();
});

test('T9: Desktop layout shows top-bar + rail + map; mobile shows compact list at 375px', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto('/dashboard/map');
  await expect(page.locator('[data-testid="map-top-bar"]')).toBeVisible();
  await expect(page.locator('[data-testid="listing-rail"]')).toBeVisible();
  await expect(page.locator('#map')).toBeVisible();

  // Mobile fallback
  await page.setViewportSize({ width: 375, height: 800 });
  await expect(page.getByTestId('mobile-map-fallback')).toBeVisible();
  await expect(page.locator('.leaflet-container')).toHaveCount(1);
  await expect(page.getByTestId('listing-rail')).toHaveCount(0);
});
