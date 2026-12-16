import { test, expect } from '@playwright/test';

test.describe('District filter roundtrip', () => {
  test('all 23 named districts are selectable and the citywide option resets the URL', async ({ page }) => {
    await page.goto('/dashboard');
    const district = page.getByRole('combobox', { name: 'District', exact: true });
    const options = district.locator('option');
    await expect(options).toHaveCount(24);
    await expect(options.first()).toHaveText('All districts');
    await expect(options.nth(1)).toHaveText('1. Innere Stadt');
    await expect(options.last()).toHaveText('23. Liesing');
    await district.selectOption({ label: '2. Leopoldstadt' });
    await expect(page).toHaveURL(/district=1020/);
    await district.selectOption('');
    await expect(page).toHaveURL(/\/dashboard$/);
    await page.goBack();
    await expect(district).toHaveValue('1020');
  });

  test('district + profile compound: both appear in URL and trigger API call', async ({ page }) => {
    const apiCalls: string[] = [];
    page.on('request', (req) => {
      const url = req.url();
      if (url.includes('/api/listings/top')) apiCalls.push(url);
    });
    await page.goto('/dashboard', { waitUntil: 'domcontentloaded' });
    await expect(page.locator('h1')).toContainText('Vienna apartments');
    const districtInput = page.getByRole('combobox', { name: 'District', exact: true });
    await expect(districtInput).toBeVisible({ timeout: 15000 });
    await districtInput.selectOption('1150');
    await page.getByRole('button', { name: 'Open filters' }).click();
    await page.locator('[data-testid="profile-selector"]').first().selectOption('owner_occupier');
    await page.getByRole('button', { name: 'Apply filters' }).click();
    await expect(page).toHaveURL(/district=1150/);
    await expect(page).toHaveURL(/profile=owner_occupier/);
    await expect.poll(() => apiCalls.some((url) =>
      url.includes('district=1150') && url.includes('profile=owner_occupier')
    )).toBe(true);
  });

  test('district + profile + maxPrice all persist across reload', async ({ page }) => {
    await page.goto('/dashboard?district=02&profile=owner_occupier&max_price=400000', { waitUntil: 'domcontentloaded' });
    await expect(page.locator('h1')).toContainText('Vienna apartments');
    const districtInput = page.getByRole('combobox', { name: 'District', exact: true });
    await expect(districtInput).toBeVisible({ timeout: 15000 });
    await expect(districtInput).toHaveValue('1020');
    await page.getByRole('button', { name: 'Open filters' }).click();
    await expect(page.locator('[data-testid="profile-selector"]').first()).toHaveValue('owner_occupier');
    await page.reload();
    await expect(page).toHaveURL(/district=02/);
    await expect(page).toHaveURL(/profile=owner_occupier/);
    await expect(page).toHaveURL(/max_price=400000/);
    await expect(districtInput).toHaveValue('1020');
    await page.getByRole('button', { name: 'Open filters' }).click();
    await expect(page.locator('[data-testid="profile-selector"]').first()).toHaveValue('owner_occupier');
  });
});
