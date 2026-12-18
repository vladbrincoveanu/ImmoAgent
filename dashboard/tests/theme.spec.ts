import { expect, test } from '@playwright/test';

test('black mode persists across pages and reloads, including the German mobile header', async ({ page }) => {
  await page.goto('/');
  const black = 'rgb(0, 0, 0)';
  await expect(page.locator('.home')).toHaveCSS('background-color', 'rgb(255, 255, 255)');
  await page.getByRole('button', { name: 'Switch to black mode' }).click();
  await expect(page.locator('.home')).toHaveCSS('background-color', black);
  await expect(page.locator('meta[name=theme-color]')).toHaveAttribute('content', '#000000');
  await page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Listings' }).click();
  await expect(page.locator('.purchase-page')).toHaveCSS('background-color', black);
  await page.reload();
  await expect(page.locator('html')).toHaveCSS('color-scheme', 'dark');
  await expect(page.locator('meta[name=theme-color]')).toHaveAttribute('content', '#000000');
  await expect(page.locator('.site-header')).toHaveCSS('background-color', black);
  await expect(page.locator('.quick-filters select').first()).toHaveCSS('color', 'rgb(245, 245, 242)');
  for (const path of ['/dashboard/map', '/dashboard/taken', '/coop', '/coop/private', '/alerts', '/mcp', '/account', '/legal', '/de']) {
    await page.goto(path);
    await expect(page.locator('body')).toHaveCSS('background-color', black);
    await expect(page.locator('main')).not.toHaveCSS('background-color', 'rgb(255, 255, 255)');
  }
  await page.setViewportSize({ width: 320, height: 720 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  await page.getByRole('button', { name: 'Hellen Modus einschalten' }).click();
  await expect(page.locator('.home')).toHaveCSS('background-color', 'rgb(255, 255, 255)');
  await expect(page.locator('meta[name=theme-color]')).toHaveAttribute('content', '#ffffff');
});

test('black mode follows the system until a visitor chooses a theme', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.goto('/dashboard/taken');
  await expect(page.locator('main')).toHaveCSS('background-color', 'rgb(0, 0, 0)');
  await page.getByRole('button', { name: 'Switch to light mode' }).press('Enter');
  await page.reload();
  await expect(page.locator('main')).toHaveCSS('background-color', 'rgb(255, 255, 255)');
});

for (const preference of ['system', 'saved']) {
  test(`the ${preference} black theme reaches the page and browser bar before hydration`, async ({ page }) => {
    await page.emulateMedia({ colorScheme: preference === 'system' ? 'dark' : 'light' });
    if (preference === 'saved') await page.addInitScript(() => localStorage.setItem('theme', 'dark'));
    // Keep the inline theme bootstrap, but withhold React and the application bundles.
    await page.route('**/_next/static/chunks/**', route => route.fulfill({ contentType: 'application/javascript', body: '' }));
    await page.goto('/');
    await expect(page.locator('.home')).toHaveCSS('background-color', 'rgb(0, 0, 0)');
    await expect(page.getByRole('button', { name: 'Switch to light mode' })).toBeVisible();
    await expect(page.locator('meta[name=theme-color]')).toHaveAttribute('content', '#000000', { timeout: 1000 });
  });
}
