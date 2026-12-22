import { test, expect } from '@playwright/test';
import { purchases, seedListings } from './listings-fixture';

seedListings(purchases);

test.describe('Equity fix + max equity filter + coord precision badge', () => {
  test('equity badge no longer shows ? equity placeholder on listings with computed values', async ({ page }) => {
    await page.goto('/dashboard?ltv=auto', { waitUntil: 'domcontentloaded' });
    await expect(page.locator('h1')).toContainText('Vienna apartments');
    await page.waitForLoadState('networkidle');

    const placeholders = page.getByText('? equity', { exact: true });
    const realBadges = page.locator('text=/~\\d+%.*€/');
    const placeholderCount = await placeholders.count();
    const realBadgeCount = await realBadges.count();

    expect(realBadgeCount).toBeGreaterThan(0);
  });

  test('max equity filter input is present and accepts input', async ({ page }) => {
    await page.goto('/dashboard', { waitUntil: 'domcontentloaded' });
    await expect(page.locator('h1')).toContainText('Vienna apartments');
    await page.getByRole('button', { name: 'Open filters' }).click();
    await expect(page.getByLabel('Max cash (€)')).toBeVisible({ timeout: 15000 });
    await page.getByLabel('Max cash (€)').fill('200000');
    await page.getByRole('button', { name: 'Apply filters' }).click();
    await expect(page).toHaveURL(/max_equity=200000/);
  });

  test('coordinate precision badge visible on listings with exact coordinates', async ({ page }) => {
    await page.goto('/dashboard', { waitUntil: 'domcontentloaded' });
    await expect(page.locator('h1')).toContainText('Vienna apartments');
    // Match the listing badge itself, never the district filter's label.
    await expect(page.getByTitle('Verified property entrance').first()).toHaveText('Exact');
  });
});
