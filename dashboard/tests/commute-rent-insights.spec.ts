import { test, expect } from '@playwright/test';
import { purchases, seedListings } from './listings-fixture';

seedListings(purchases);

test.describe('Commute calculator + rent yield + max-commute filter', () => {
  test('commute endpoint returns walk + transit times with route', async ({ request }) => {
    const res = await request.get(
      '/api/commute?lat=48.21&lon=16.37&dest_lat=48.2082&dest_lon=16.3738&dest_name=Stephansplatz'
    );
    expect(res.ok()).toBeTruthy();
    const data = await res.json();
    expect(data.destination.name).toBe('Stephansplatz');
    expect(data.walk.minutes).toBeGreaterThan(0);
    expect(data.walk.km).toBeGreaterThan(0);
    expect(data.transit.minutes).toBeGreaterThan(0);
    expect(data.transit.route.from).toBeTruthy();
    expect(data.transit.route.to).toBeTruthy();
    expect(['transit', 'walk']).toContain(data.recommended.mode);
  });

  test('commute distinguishes a zero coordinate from missing or invalid parameters', async ({ request }) => {
    const url = '/api/commute?lat=48.21&lon=16.37&dest_lat=0';
    const response = await request.get(url + '&dest_lon=0');
    expect(response.ok()).toBeTruthy();
    expect((await response.json()).destination).toMatchObject({ lat: 0, lon: 0 });
    for (const suffix of ['', '&dest_lon=', '&dest_lon=181']) {
      expect((await request.get(url + suffix)).status()).toBe(400);
    }
  });

  test('destinations endpoint returns 10 presets', async ({ request }) => {
    const res = await request.get('/api/destinations');
    expect(res.ok()).toBeTruthy();
    const data = await res.json();
    expect(data.destinations.length).toBeGreaterThanOrEqual(10);
    expect(data.destinations[0]).toHaveProperty('name');
    expect(data.destinations[0]).toHaveProperty('lat');
    expect(data.destinations[0]).toHaveProperty('lon');
  });

  test('rent-estimate endpoint returns monthly rent + yield for a listing', async ({ request }) => {
    const res = await request.get('/api/rent-estimate?area_m2=80&price_total=400000&bezirk=1050');
    expect(res.ok()).toBeTruthy();
    const data = await res.json();
    expect(data.monthly_rent_eur).toBeGreaterThan(0);
    expect(data.annual_rent_eur).toBeGreaterThan(0);
    expect(data.gross_yield_pct).toBeGreaterThan(0);
    expect(data.rent_per_m2).toBeGreaterThan(0);
  });

  test('top listings API now returns coordinates (stored or centroid fallback)', async ({ request }) => {
    const res = await request.get('/api/listings/top?profile=default');
    expect(res.ok()).toBeTruthy();
    const data = await res.json();
    const withCoords = data.listings.filter((l: { coordinates?: { lat: number; lon: number } | null }) => l.coordinates != null);
    expect(withCoords.length).toBeGreaterThan(0);
  });

  test('listing detail API returns coordinates', async ({ request }) => {
    const topRes = await request.get('/api/listings/top?profile=default');
    const top = await topRes.json();
    const id = top.listings[0]._id;
    const res = await request.get(`/api/listings/${id}`);
    expect(res.ok()).toBeTruthy();
    const data = await res.json();
    expect(data.coordinates).toBeTruthy();
    expect(typeof data.coordinates.lat).toBe('number');
    expect(typeof data.coordinates.lon).toBe('number');
  });

  test('dashboard shows CommuteFilter with destination dropdown', async ({ page }) => {
    await page.goto('/dashboard', { waitUntil: 'domcontentloaded' });
    await page.getByRole('button', { name: 'Open filters' }).click();
    await expect(page.locator('[data-testid="commute-filter"]')).toBeVisible();
    const dropdown = page.locator('[data-testid="commute-destination"]');
    await expect(dropdown).toBeVisible();
    await expect(dropdown).toContainText(/stephansplatz/i);
    const opts = await dropdown.locator('option').allTextContents();
    expect(opts.length).toBeGreaterThan(1);
    expect(opts.some((o) => o.toLowerCase().includes('stephansplatz'))).toBeTruthy();
  });

  test('commute filter narrows listings when max_commute set', async ({ page }) => {
    await page.goto('/dashboard?profile=default');
    const cards = page.locator('.listing-card');
    await expect(cards).toHaveCount(6);
    // The sixth flat has no address to walk from.
    await page.goto('/dashboard?profile=default&dest_name=Stephansplatz%20(city%20center)&dest_lat=48.2082&dest_lon=16.3738&max_commute=30');
    await expect(cards).toHaveCount(5);
    await expect(cards.filter({ hasText: 'Fixture flat 6' })).toHaveCount(0);
  });

  test('U-Bahn dots render with a permanent name label on the map', async ({ page }) => {
    await page.goto('/dashboard/map', { waitUntil: 'domcontentloaded' });
    await expect(page.locator('.map-desktop .leaflet-container')).toBeVisible();
    await page.getByTestId('layers-btn').click();
    await page.getByTestId('layer-row-stations').click();
    await expect(page.locator('path[stroke="#1d4ed8"]').first()).toBeAttached();
    await expect(page.locator('.leaflet-infra-label').filter({ hasText: /Stephansplatz|Karlsplatz|Praterstern/ }).first()).toBeAttached();
  });

  test('map uses the same ranking as the list', async ({ page }) => {
    await page.goto('/dashboard/map', { waitUntil: 'domcontentloaded' });
    await expect(page.locator('.map-desktop .leaflet-container')).toBeVisible({ timeout: 10000 });
    await expect(page.getByTestId('profile-selector')).toHaveCount(0);
    await expect(page.getByTestId('map-top-bar')).toBeVisible();
  });

});
