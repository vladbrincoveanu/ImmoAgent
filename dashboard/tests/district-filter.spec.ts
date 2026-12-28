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

  test('district + U-Bahn compound: both appear in URL and trigger API call', async ({ page }) => {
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
    await page.getByText('10 min', { exact: true }).click();
    await page.getByRole('button', { name: 'Apply filters' }).click();
    await expect(page).toHaveURL(/district=1150/);
    await expect(page).toHaveURL(/max_ubahn_walk=10/);
    await expect.poll(() => apiCalls.some((url) =>
      url.includes('district=1150') && url.includes('max_ubahn_walk=10')
    )).toBe(true);
  });

  test('district + U-Bahn + maxPrice all persist across reload', async ({ page }) => {
    await page.goto('/dashboard?district=02&max_ubahn_walk=10&max_price=400000', { waitUntil: 'domcontentloaded' });
    await expect(page.locator('h1')).toContainText('Vienna apartments');
    const districtInput = page.getByRole('combobox', { name: 'District', exact: true });
    await expect(districtInput).toBeVisible({ timeout: 15000 });
    await expect(districtInput).toHaveValue('1020');
    await page.getByRole('button', { name: 'Open filters' }).click();
    await expect(page.getByRole('radio', { name: '10 min' })).toBeChecked();
    await page.reload();
    await expect(page).toHaveURL(/district=02/);
    await expect(page).toHaveURL(/max_ubahn_walk=10/);
    await expect(page).toHaveURL(/max_price=400000/);
    await expect(districtInput).toHaveValue('1020');
    await page.getByRole('button', { name: 'Open filters' }).click();
    await expect(page.getByRole('radio', { name: '10 min' })).toBeChecked();
  });

  test('the drawer picks several districts and the filter bar keeps the choice', async ({ page }) => {
    await page.goto('/dashboard?district=07');
    await page.getByRole('button', { name: 'Open filters' }).click();
    const picker = page.getByRole('dialog').getByRole('group', { name: 'District' });
    await picker.locator('summary').click();
    await expect(picker.getByRole('checkbox', { name: '7. Neubau' })).toBeChecked();
    await picker.getByRole('checkbox', { name: '6. Mariahilf', exact: true }).check();
    await picker.getByRole('checkbox', { name: '20. Brigittenau' }).check();
    await expect(picker.locator('summary')).toHaveText('3 districts');
    await page.getByRole('button', { name: 'Apply filters' }).click();
    await expect(page).toHaveURL(/district=1060%2C1070%2C1200/);
    const bar = page.getByRole('combobox', { name: 'District', exact: true });
    await expect(bar.locator('option:checked')).toHaveText('3 districts');
    await page.getByRole('button', { name: 'Open filters' }).click();
    await picker.locator('summary').click();
    await picker.getByRole('checkbox', { name: 'All districts' }).check();
    await page.getByRole('button', { name: 'Apply filters' }).click();
    await expect(page).toHaveURL(/\/dashboard$/);
    await expect(bar).toHaveValue('');
  });
});
