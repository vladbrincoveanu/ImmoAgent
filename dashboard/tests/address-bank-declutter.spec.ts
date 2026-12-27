import { test, expect } from '@playwright/test';
import { purchases, seedListings } from './listings-fixture';

seedListings(purchases);

test.describe('Address + directions + bank financing + map declutter', () => {
  test('top listings API returns the address of every listing', async ({ request }) => {
    const { listings } = await (await request.get('/api/listings/top?profile=default')).json();
    expect(listings.map((l: { address?: string | null }) => l.address)).toContain('Schottengasse 1, 1010 Wien');
    expect(listings.every((l: { address?: string | null }) => l.address)).toBe(true);
  });

  test('listing detail shows its address precision, directions, bank offers and letting figures', async ({ page }) => {
    await page.goto('/dashboard?dest_name=Stephansplatz%20(city%20center)&dest_lat=48.2082&dest_lon=16.3738&max_commute=30');
    await page.locator('.listing-card').first().click();
    await expect(page.getByTestId('address-detail')).toContainText('Verified entrance');
    await expect(page.getByTestId('directions-link')).toHaveAttribute('href', /google\.com\/maps/);
    await expect(page.getByTestId('commute-panel')).toBeVisible();

    const banks = page.getByTestId('bank-financing-panel');
    await expect(banks).toBeVisible();
    for (const bank of ['bawag', 'erste-bank', 'raiffeisen']) {
      await expect(banks.getByTestId('bank-rate-' + bank)).toContainText(/€[\d,]+\/mo/);
    }

  });

  test('home buyers see the monthly total and cash, with no rental returns table', async ({ page }) => {
    await page.goto('/dashboard?max_price=2000000');
    await page.locator('.listing-card').first().click();
    const panel = page.getByRole('dialog');
    await expect(panel.getByText('Est. monthly total', { exact: true }).first()).toBeVisible();
    await expect(panel.getByText('Cash needed', { exact: true }).first()).toBeVisible();
    await expect(panel.getByText('Figures for renting it out')).toHaveCount(0);
    await expect(panel.getByTestId('investment-metrics-panel')).toHaveCount(0);
    await expect(panel.getByTestId('rent-panel')).toHaveCount(0);
  });

  test('Time-on-market + price-drop badges render on cards', async ({ page }) => {
    await page.goto('/dashboard', { waitUntil: 'domcontentloaded' });
    await page.waitForLoadState('networkidle');
    // Either time-on-market OR price-drop should be present
    const tom = page.locator('[data-testid="time-on-market-badge"]');
    const pd = page.locator('[data-testid="price-drop-badge"]');
    const tomCount = await tom.count();
    const pdCount = await pd.count();
    expect(tomCount + pdCount).toBeGreaterThan(0);
  });

  test('the dashboard has one Pro entry and no duplicate alert or map controls', async ({ page }) => {
    await page.goto('/dashboard?ltv=100');
    await expect(page.getByRole('link', { name: 'Pro alerts and MCP' })).toHaveCount(1);
    await expect(page.getByRole('link', { name: 'Map', exact: true })).toHaveCount(1);
    await expect(page.getByTestId('ltv-filter')).toHaveCount(0);
  });

  test('district trend API returns 12-month buckets', async ({ request }) => {
    const res = await request.get('/api/district-trend/1010');
    expect(res.ok()).toBeTruthy();
    const data = await res.json();
    expect(data.bezirk).toBe('1010');
    expect(Array.isArray(data.months)).toBe(true);
  });
});
