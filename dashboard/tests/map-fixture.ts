import { expect, type Page } from '@playwright/test';
import type { Map } from 'leaflet';

/** Opens the map with its pins, and collects the errors the page reports from then on. */
export async function openMap(page: Page, path = '/dashboard/map') {
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', msg => {
    // Map tiles and photos come from other sites.
    if (msg.type() === 'error' && !/failed to (load resource|fetch)/i.test(msg.text())) errors.push(msg.text());
  });
  await page.goto(path, { waitUntil: 'domcontentloaded' });
  await expect(page.locator('.leaflet-marker-icon').first()).toBeVisible();
  return errors;
}

/** Selecting a home flies there. Waits until the map has stopped. */
export const settled = (page: Page) => expect.poll(async () => {
  const before = await mapView(page);
  await page.evaluate(() => new Promise(resolve => { setTimeout(resolve, 250); }));
  return JSON.stringify(await mapView(page)) === JSON.stringify(before);
}, { timeout: 10_000 }).toBe(true);

/** Leaflet ignores zoom clicks while it is still animating the last one. */
export async function zoom(page: Page, direction: 'in' | 'out') {
  const ended = page.locator('.leaflet-container').evaluate(element => new Promise<void>(resolve => {
    (element as HTMLElement & { __map: Map }).__map.once('zoomend', () => resolve());
  }));
  await page.locator('.leaflet-control-zoom-' + direction).click();
  await ended;
}

export const mapView = (page: Page) => page.locator('.leaflet-container').evaluate(element => {
  const { __map } = element as HTMLElement & { __map: Map };
  const { lat, lng } = __map.getCenter();
  return { zoom: __map.getZoom(), lat, lng };
});
