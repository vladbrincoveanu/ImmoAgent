import { expect, test } from '@playwright/test';

const FIXTURES = [{
  _id: 'geo-0', title: 'A', url: 'https://example.com/0', source_enum: 'willhaben',
  bezirk: '1070', price_total: 300000, area_m2: 70, rooms: 3, score: 40,
  image_url: '/vienna-small.webp', coordinates: { lat: 48.2, lon: 16.35 }, coordinate_source: 'exact',
  landmark_hint: null, price_is_estimated: false,
}];

test.beforeEach(async ({ page }) => {
  await page.route('**/api/listings/map**', (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ listings: FIXTURES, total: 1 }) }));
  await page.route('**/api/listings/stream**', (route) =>
    route.fulfill({ status: 200, contentType: 'text/event-stream', body: '' }));
});

// The phone layout ends at 767px. desktop-redesign covers a phone and a desktop.
test('map renders at the narrowest desktop width', async ({ page }) => {
  await page.setViewportSize({ width: 768, height: 800 });
  await page.goto('/dashboard/map?sort=score_desc');
  await expect(page.locator('.leaflet-container')).toBeVisible();
  await expect(page.locator('.leaflet-marker-icon')).toHaveCount(1);
  await expect(page.getByTestId('listing-rail')).toBeVisible();
});
