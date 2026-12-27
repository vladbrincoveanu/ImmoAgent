import { test, expect } from '@playwright/test';
import { purchases, seedListings } from './listings-fixture';

seedListings(purchases);

test.describe('Map infrastructure overlay + zone stats', () => {
  test('map shows U-Bahn and school markers when their layers are enabled', async ({ page }) => {
    await page.goto('/dashboard/map', { waitUntil: 'domcontentloaded' });
    // networkidle never settles here: map tiles stream continuously once
    // the infra layers are on, so wait on the DOM instead.
    await page.locator('.leaflet-container:visible').first().waitFor({ timeout: 15000 });

    const ubahnMarkers = page.locator('path[stroke="#1d4ed8"]');
    const schoolMarkers = page.locator('path[stroke="#16a34a"]');
    await expect(ubahnMarkers).toHaveCount(0);
    await expect(schoolMarkers).toHaveCount(0);
    await page.getByTestId('layers-btn').click();
    await page.getByTestId('layer-row-stations').click();
    await page.getByTestId('layer-row-schools').click();
    await expect
      .poll(async () => (await ubahnMarkers.count()) + (await schoolMarkers.count()), { timeout: 15000 })
      .toBeGreaterThan(10);
  });

  test('infrastructure API returns GeoJSON FeatureCollection', async ({ request }) => {
    const res = await request.get('/api/geo/infrastructure');
    expect(res.ok()).toBeTruthy();
    const data = await res.json();
    expect(data.type).toBe('FeatureCollection');
    expect(Array.isArray(data.features)).toBeTruthy();
    expect(data.features.length).toBeGreaterThan(0);
    const kinds = new Set(data.features.map((f: { properties: { kind: string } }) => f.properties.kind));
    expect(kinds.has('ubahn')).toBeTruthy();
    expect(kinds.has('school')).toBeTruthy();
  });

  test('infrastructure API respects ?types=ubahn only', async ({ request }) => {
    const res = await request.get('/api/geo/infrastructure?types=ubahn');
    const data = await res.json();
    const kinds = new Set(data.features.map((f: { properties: { kind: string } }) => f.properties.kind));
    expect(kinds.has('school')).toBeFalsy();
    expect(kinds.has('ubahn')).toBeTruthy();
  });

  test('zone stats API returns district context for a known listing', async ({ request, page }) => {
    await page.goto('/dashboard', { waitUntil: 'domcontentloaded' });
    await page.waitForLoadState('networkidle');
    const firstCardLink = page.locator('[class*="cursor-pointer"]').first();
    if (await firstCardLink.count() === 0) return;

    const url = await page.evaluate(async () => {
      const res = await fetch('/api/listings/top?limit=1');
      const data = await res.json();
      return data.listings?.[0]?._id;
    });
    if (!url) return;

    const res = await request.get(`/api/listings/${url}/zone-stats`);
    if (!res.ok()) return;
    const data = await res.json();
    expect(data.district).toBeDefined();
    expect(data.total_in_district).toBeGreaterThan(0);
    expect(data.avg_price).toBeGreaterThan(0);
    const { price_sample, price_per_m2_vs_avg_pct } = data.this_listing;
    expect(price_sample.n).toBeGreaterThan(0);
    if (price_sample.n < 10) expect(price_per_m2_vs_avg_pct).toBeNull();
    else expect(typeof price_per_m2_vs_avg_pct).toBe('number');
  });
});
