import { test, expect } from '@playwright/test';

test('co-op filter toggles and shows only co-op listings', async ({ page }) => {
  const errors: string[] = [];
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });

  await page.goto('/dashboard/map');
  const response = page.waitForResponse(r =>
    r.url().includes('/api/listings/map?') && r.url().includes('genossenschaft=true'));
  const toggle = page.getByRole('button', { name: /co-op/i });
  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-pressed', 'true');
  await expect(page).toHaveURL(/genossenschaft=true/);
  const result = await response;
  expect(result.ok()).toBe(true);
  const { listings } = await result.json();
  expect(listings.every((item: { is_genossenschaft: boolean }) => item.is_genossenschaft)).toBe(true);
  if (listings.length) {
    await expect(page.locator('#map')).toBeVisible();
  } else {
    await expect(page.getByText('No listings match your filters.')).toBeVisible();
  }
  expect(errors).toHaveLength(0);
});
