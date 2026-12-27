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
    await expect.poll(() => ubahnMarkers.count()).toBeGreaterThan(5);
    await expect.poll(() => schoolMarkers.count()).toBeGreaterThan(5);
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

  test('zone stats API compares a listing with its district', async ({ request }) => {
    const { listings } = await (await request.get('/api/listings/top?district=1010')).json();
    const cheapest = listings.find((l: { title: string }) => l.title === 'Fixture flat 1');
    const res = await request.get(`/api/listings/${cheapest._id}/zone-stats`);
    expect(res.status()).toBe(200);
    const data = await res.json();
    expect(data.district).toBe('1010');
    expect(data.total_in_district).toBeGreaterThanOrEqual(3);
    expect(data.avg_price).toBeGreaterThan(300000);
    // Three homes are too few to compare against.
    const { price_sample, price_per_m2_vs_avg_pct } = data.this_listing;
    expect(price_sample.n).toBeGreaterThan(0);
    if (price_sample.n < 10) expect(price_per_m2_vs_avg_pct).toBeNull();
    else expect(typeof price_per_m2_vs_avg_pct).toBe('number');
  });

});
