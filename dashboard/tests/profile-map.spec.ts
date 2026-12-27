import { test, expect } from '@playwright/test';
import { purchases, seedListings } from './listings-fixture';

seedListings(purchases);

for (const profile of ['urban_professional', 'default']) {
  test('the map accepts old ' + profile + ' links without switching scores', async ({ page }) => {
    await page.goto('/dashboard/map?profile=' + profile);
    await expect(page.locator('.map-desktop .leaflet-container')).toBeVisible({ timeout: 10000 });
    await expect(page.locator('[data-testid="profile-selector"]')).toHaveCount(0);
    const load = async (q: string) => (await (await page.request.get('/api/listings/map?district=1020' + q)).json()).listings;
    const original = await load('');
    expect(original.length).toBeGreaterThan(0);
    expect(await load('&profile=' + profile)).toEqual(original);
  });
}
