import { test, expect } from '@playwright/test';
import { purchases, seedListings } from './listings-fixture';

seedListings(purchases);

for (const width of [1280, 375]) {
  test(`list and map are two views of one search at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 812 });
    await page.goto('/dashboard?max_price=900000&min_rooms=2');
    const views = page.getByRole('navigation', { name: 'View' });
    await expect(views.getByRole('link', { name: 'List' })).toHaveAttribute('aria-current', 'page');
    await views.getByRole('link', { name: 'Map' }).click();
    await expect(page).toHaveURL(/\/dashboard\/map\?max_price=900000&min_rooms=2$/);
    await expect(views.getByRole('link', { name: 'Map' })).toHaveAttribute('aria-current', 'page');

    // The menu has one entry for both, and it stays marked on the map.
    const menu = page.locator('#site-links');
    await expect(menu.locator('a[href^="/dashboard/map"]')).toHaveCount(0);
    await expect(menu.locator('a[href^="/dashboard?"]')).toHaveAttribute('aria-current', 'page');

    await views.getByRole('link', { name: 'List' }).click();
    await expect(page).toHaveURL(/\/dashboard\?max_price=900000&min_rooms=2$/);
  });
}

test('the co-op map switches to the co-op list with the same filters', async ({ page }) => {
  await page.goto('/dashboard/map?genossenschaft=true&district=1220&max_price=900&min_rooms=2.5&min_area=50');
  await page.getByRole('navigation', { name: 'View' }).getByRole('link', { name: 'List' }).click();
  await expect(page).toHaveURL(/\/coop\?bezirk=1220&rent_max=900&rooms_min=2\.5&area_min=50$/);
  await expect(page.getByTestId('filter-bezirk')).toHaveValue('1220');
  // The carried half room must not block the next search.
  await page.getByTestId('filter-q').fill('Gasse');
  await page.getByTestId('filter-apply').click();
  await expect(page).toHaveURL(/q=Gasse&.*rooms_min=2\.5/);
});
