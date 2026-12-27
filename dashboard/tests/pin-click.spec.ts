import { test, expect } from '@playwright/test';
import { purchases, seedListings } from './listings-fixture';
import { mapView, openMap, settled, zoom } from './map-fixture';

seedListings(purchases);

test.describe('Pin click → sidebar selection (the critical bug)', () => {
  test('clicking a marker: selection card opens AND sidebar highlights AND zoom does NOT lock the map', async ({ page }) => {
    const errors = await openMap(page);
    await page.locator('.leaflet-marker-icon').first().dispatchEvent('click');
    await expect(page.getByTestId('selected-card')).toBeVisible();
    await expect(page.locator('[data-testid="slim-listing-card"][aria-pressed="true"]')).toBeVisible();

    await settled(page);
    const start = await mapView(page);
    await zoom(page, 'out');
    await expect.poll(async () => (await mapView(page)).zoom).toBeLessThan(start.zoom);
    const out = await mapView(page);
    await zoom(page, 'in');
    await expect.poll(async () => (await mapView(page)).zoom).toBeGreaterThan(out.zoom);
    expect(errors).toEqual([]);
  });

  test('sidebar click selects listing on map and selection card opens', async ({ page }) => {
    const errors = await openMap(page);
    const first = page.getByTestId('slim-listing-card').first();
    const title = await first.getByTestId('title').innerText();
    await first.click();
    await expect(page.getByTestId('selected-card')).toContainText(title);
    await expect(first).toHaveAttribute('aria-pressed', 'true');
    expect(errors).toEqual([]);
  });
});
