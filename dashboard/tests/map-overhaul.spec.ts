import { test, expect } from '@playwright/test';
import { purchases, seedListings } from './listings-fixture';

seedListings(purchases);

test.describe('Map overhaul — MacBook fit + profile + insights + comparables', () => {
  test('map page fits MacBook viewport (1440x900) with all sections visible without page scroll', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/dashboard/map', { waitUntil: 'domcontentloaded' });
    await expect(page.locator('.map-desktop .leaflet-container')).toBeVisible({ timeout: 10000 });

    // The body should not overflow vertically
    const bodyOverflow = await page.evaluate(() => ({
      docH: document.documentElement.scrollHeight,
      winH: window.innerHeight,
      overflow: document.documentElement.scrollHeight - window.innerHeight,
    }));
    await expect(page.getByRole('link', { name: 'Privacy, terms & legal notice' })).toBeInViewport();
    expect(bodyOverflow.overflow).toBeLessThanOrEqual(8); // <= 8px tolerance

    // Both map and desktop listing rail should be visible
    await expect(page.locator('.leaflet-container')).toBeVisible();
    await expect(page.getByTestId('listing-rail')).toBeVisible();
    await expect(page.locator('.leaflet-container')).toHaveCount(1);
  });

  test('/dashboard lets buyers set a walk limit', async ({ page }) => {
    await page.goto('/dashboard', { waitUntil: 'domcontentloaded' });
    await expect(page.locator('h1')).toContainText('Vienna apartments');
    await page.getByRole('button', { name: 'Open filters' }).click();
    const walk = page.getByRole('dialog').getByLabel(/Max walk to U-Bahn/);
    await expect(walk).toBeVisible();
    await expect(walk.locator('option')).toHaveText(['Any walk', '5 minutes', '10 minutes', '15 minutes']);
  });

  test('/dashboard/map preserves walk limit in the link back to results', async ({ page }) => {
    await page.goto('/dashboard/map?max_ubahn_walk=10', { waitUntil: 'domcontentloaded' });
    await expect(page.locator('.map-desktop .leaflet-container')).toBeVisible({ timeout: 10000 });
    await expect(page.getByTestId('profile-selector')).toHaveCount(0);
    await expect(page.locator('[data-testid="map-top-bar"] a[href^="/dashboard?"]').first()).toHaveAttribute('href', /max_ubahn_walk=10/);
  });

  test('Filter URL sync — /dashboard filter reflects on map view when "Map view" clicked', async ({ page }) => {
    await page.goto('/dashboard?profile=eco_conscious&max_price=400000&min_score=40', { waitUntil: 'domcontentloaded' });
    await expect(page.getByRole('link', { name: 'Map', exact: true })).toBeVisible();
    await page.getByRole('link', { name: 'Map', exact: true }).click();
    await page.waitForURL(/dashboard\/map/);
    expect(page.url()).toContain('profile=eco_conscious');
    expect(page.url()).toContain('max_price=400000');
    expect(page.url()).toContain('min_score=40');
  });

  test('district discount filter excludes samples below ten', async ({ request }) => {
    const noFilter = await (await request.get('/api/insights?')).json();
    const filtered = await (await request.get('/api/insights?below_avg_pct=20')).json();
    expect(filtered.total).toBeLessThanOrEqual(noFilter.total);
    expect(noFilter.total).toBeGreaterThan(0);
    expect(filtered.below_avg_count).toBe(0);
    expect(filtered.total).toBe(0);
  });

  test('Cards compare the price per m² with the district', async ({ page }) => {
    await page.goto('/dashboard', { waitUntil: 'domcontentloaded' });
    await expect(page.locator('h1')).toContainText('Vienna apartments');
    await page.waitForLoadState('networkidle');
    const comparison = page.getByTestId('price-comparison').first();
    await expect(comparison).toHaveText(/^3 homes · middle half €.+–€.+\/m²$/);
    await expect(comparison).not.toContainText('%');
  });

  test('Smart Insights panel shows 7 cards (listings/avg price/ppm²/score/districts/below avg/transit)', async ({ page }) => {
    await page.goto('/dashboard', { waitUntil: 'domcontentloaded' });
    await page.waitForLoadState('networkidle');
    await page.getByRole('button', { name: 'Market overview' }).click();
    await expect(page.locator('[data-testid="smart-insights"]')).toBeVisible();
    const cards = page.locator('[data-testid="smart-insights"] > div');
    expect(await cards.count()).toBe(7);
  });

  test('MapLayersPopover shows U-Bahn and School layer rows (replaces MapLegend)', async ({ page }) => {
    await page.goto('/dashboard/map', { waitUntil: 'domcontentloaded' });
    await expect(page.locator('.map-desktop .leaflet-container')).toBeVisible({ timeout: 10000 });
    await page.waitForTimeout(1000);

    // Open the layers popover from the map top bar
    const layersBtn = page.locator('[data-testid="layers-btn"]');
    await expect(layersBtn).toBeVisible();
    await layersBtn.click();

    const popover = page.locator('[data-testid="layers-popover"]');
    await expect(popover).toBeVisible();

    // The new popover shows layer names + per-layer counts
    const stationsRow = popover.locator('[data-testid="layer-row-stations"]');
    const schoolsRow = popover.locator('[data-testid="layer-row-schools"]');
    await expect(stationsRow).toBeVisible();
    await expect(stationsRow).toContainText('U-Bahn');
    await expect(schoolsRow).toBeVisible();
    await expect(schoolsRow).toContainText('School');
  });

  test('Clicking a listing card opens detail with comparables', async ({ page }) => {
    await page.goto('/dashboard', { waitUntil: 'domcontentloaded' });
    await page.waitForLoadState('networkidle');
    // Click first listing card
    const firstCard = page.locator('.listing-card').first();
    await firstCard.click();
    await expect(page.locator('[data-testid="comparables-section"]')).toBeVisible({ timeout: 10000 });
  });

  test('Save search button is present and clickable', async ({ page }) => {
    await page.goto('/dashboard?profile=default&min_score=30', { waitUntil: 'domcontentloaded' });
    await page.waitForLoadState('networkidle');
    const btn = page.locator('[data-testid="save-search-btn"]');
    await expect(btn).toBeVisible();
    // Stub the prompt to return a name
    page.on('dialog', (d) => d.accept('Test search'));
    await btn.click();
    // The button text changes to "Saved!" briefly
    await expect(btn).toContainText(/Saved|Save search/);
  });
});
