import { test, expect } from '@playwright/test';

test('a district that is one neighbourhood has a single choice, which takes over a saved exception', async ({ page }) => {
  await page.goto('/dashboard');
  await page.getByText('Location preferences').click();
  const district = page.getByLabel('District to rank');
  const preference = page.getByLabel('District preference');
  await expect(page.getByLabel('Innere Stadt', { exact: true })).toHaveCount(0);

  await page.locator('input[type=file][accept=".json"]').setInputFiles({
    name: 'areas.json', mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify({ districts: { 1010: 4 }, graetzl: { 101: 15, 201: 12 } })),
  });
  await expect(preference).toHaveValue('15');

  const saved = page.waitForRequest(r => r.url().endsWith('/api/account/ranking') && r.method() === 'POST');
  await page.getByRole('button', { name: 'Apply preferences' }).click();
  expect((await saved).postDataJSON()).toEqual({ areas: { districts: { 1010: 15 }, graetzl: { 201: 12 } } });

  await district.selectOption('2');
  await expect(page.locator('details label select')).toHaveCount(10);
});
