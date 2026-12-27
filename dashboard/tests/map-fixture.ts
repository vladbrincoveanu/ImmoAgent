import { expect, type Page, type Request } from '@playwright/test';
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

/** Leaflet ignores zoom clicks while it is still animating the last one. */
export async function zoom(page: Page, direction: 'in' | 'out') {
  await page.locator('.leaflet-control-zoom-' + direction).click();
  await expect(page.locator('.leaflet-zoom-anim')).toHaveCount(0);
}

export const mapView = (page: Page) => page.locator('.leaflet-container').evaluate(element => {
  const { __map } = element as HTMLElement & { __map: Map };
  const { lat, lng } = __map.getCenter();
  return { zoom: __map.getZoom(), lat, lng };
});

/** The page closes an unsupported stream itself, so the request can end as finished or as failed. */
export const streamEnded = (page: Page) => new Promise<void>(resolve => {
  const done = (req: Request) => { if (req.url().endsWith('/api/listings/stream')) resolve(); };
  page.on('requestfinished', done);
  page.on('requestfailed', done);
});
