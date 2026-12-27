import { test, expect } from '@playwright/test';
import { purchases, seedListings } from './listings-fixture';
import { mapView, openMap, settled, zoom } from './map-fixture';

seedListings(purchases);

test.describe('Map interaction freeze tests', () => {
  test('repeated zooming and a pan move the map without errors', async ({ page }) => {
    const errors = await openMap(page);
    const start = await mapView(page);
    for (let i = 0; i < 5; i++) await zoom(page, 'in');
    await expect.poll(async () => (await mapView(page)).zoom).toBeGreaterThan(start.zoom);

    const zoomed = await mapView(page);
    const box = (await page.locator('.leaflet-container').boundingBox())!;
    await page.mouse.move(box.x + box.width / 3, box.y + box.height / 3);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width / 3 + 150, box.y + box.height / 3 + 50, { steps: 5 });
    await page.mouse.up();
    await expect.poll(async () => (await mapView(page)).lng).toBeLessThan(zoomed.lng);

    for (let i = 0; i < 5; i++) await zoom(page, 'out');
    await expect.poll(async () => (await mapView(page)).zoom).toBeLessThan(zoomed.zoom);
    expect(errors).toEqual([]);
  });

  test('every pin can be selected one after another, and the map still zooms', async ({ page }) => {
    const errors = await openMap(page);
    const pins = page.locator('.leaflet-marker-icon');
    const count = await pins.count();
    expect(count).toBeGreaterThan(1);
    const seen = new Set<string>();
    for (let i = 0; i < count; i++) {
      // Selecting a home moves the map, so the next pin may be off screen.
      await pins.nth(i).dispatchEvent('click');
      const selected = page.locator('[data-testid="slim-listing-card"][aria-pressed="true"]').getByTestId('title');
      await expect.poll(async () => await selected.count() ? seen.has(await selected.innerText()) : true).toBe(false);
      seen.add(await selected.innerText());
      await expect(page.getByTestId('selected-card')).toContainText([...seen].at(-1)!);
    }
    await settled(page);
    const before = await mapView(page);
    await zoom(page, 'out');
    await expect.poll(async () => (await mapView(page)).zoom).toBeLessThan(before.zoom);
    expect(errors).toEqual([]);
  });

  test('pin click shows SelectedCard at bottom-left 320px, map click dismisses it', async ({ page }) => {
    const errors = await openMap(page);
    const leaflet = page.locator('.leaflet-container');
    await page.locator('.leaflet-marker-icon').first().click({ force: true });

    const card = page.getByTestId('selected-card');
    await expect(card).toBeVisible();
    const box = (await card.boundingBox())!;
    const map = (await leaflet.boundingBox())!;
    expect(box.width).toBe(320);
    expect(box.x - map.x).toBeGreaterThanOrEqual(0);
    expect(box.x - map.x).toBeLessThan(50);
    expect(box.y + box.height).toBeCloseTo(map.y + map.height - 20, 0);
    await expect(card.getByTestId('view-listing-cta')).toBeVisible();

    await leaflet.click({ position: { x: 80, y: 80 } });
    await expect(card).not.toBeVisible();
    expect(errors).toEqual([]);
  });
});
