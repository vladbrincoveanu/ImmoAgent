import { test, expect } from '@playwright/test';
import { purchases, seedListings } from './listings-fixture';

seedListings(purchases);

test.describe('Equity fix + max equity filter + coord precision badge', () => {
  test('equity badge no longer shows ? equity placeholder on listings with computed values', async ({ page }) => {
    await page.goto('/dashboard?ltv=auto', { waitUntil: 'domcontentloaded' });
    await expect(page.locator('h1')).toContainText('Vienna apartments');
    await expect(page.locator('text=/~\\d+%.*€/').first()).toBeVisible();
    await expect(page.getByText('? equity', { exact: true })).toHaveCount(0);
  });

  test('max equity filter input is present and accepts input', async ({ page }) => {
    await page.goto('/dashboard', { waitUntil: 'domcontentloaded' });
    await expect(page.locator('h1')).toContainText('Vienna apartments');
    // Text typed before the page is interactive is lost, so type it again.
    await expect(async () => {
      await page.getByLabel('Cash you have (€)').fill('');
      await page.getByLabel('Cash you have (€)').fill('200000');
      await expect(page).toHaveURL(/max_equity=200000/, { timeout: 2000 });
    }).toPass();
  });

  test('coordinate precision badge visible on listings with exact coordinates', async ({ page }) => {
    await page.goto('/dashboard', { waitUntil: 'domcontentloaded' });
    await expect(page.locator('h1')).toContainText('Vienna apartments');
    // Match the listing badge itself, never the district filter's label.
    await expect(page.getByTitle('Verified property entrance').first()).toHaveText('Exact');
  });
});
