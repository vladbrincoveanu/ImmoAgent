import { expect, test, type Page } from '@playwright/test';
import { purchases, seedListings } from './listings-fixture';

seedListings(purchases);

const cards = (page: Page) => page.locator('.listing-card');
const pick = (page: Page, value: string) => page.getByRole('combobox', { name: 'District', exact: true }).selectOption(value);

test('going back to a recent search needs no request, even offline, and Refresh still asks the server', async ({ page, context }) => {
  const asked: string[] = [];
  page.on('request', request => {
    if (request.url().includes('/api/listings/top')) asked.push(request.url());
  });
  await page.goto('/dashboard?district=1010');
  await expect(cards(page).first()).toBeVisible();
  const first = await cards(page).allTextContents();
  await pick(page, '1020');
  await expect(page).toHaveURL(/district=1020/);
  await expect.poll(() => asked.length).toBe(2);
  await expect(page.getByRole('button', { name: 'Refresh', exact: true })).toBeEnabled();
  await expect.poll(() => cards(page).allTextContents()).not.toEqual(first);

  await context.setOffline(true);
  await pick(page, '1010');
  await expect.poll(() => cards(page).allTextContents()).toEqual(first);
  await context.setOffline(false);
  expect(asked).toHaveLength(2);

  await page.getByRole('button', { name: 'Refresh', exact: true }).click();
  await expect.poll(() => asked.length).toBe(3);
  expect(asked[2]).toContain('refresh=1');
});

test('typing a price sends one request', async ({ page }) => {
  await page.goto('/dashboard?district=1010');
  await expect(cards(page).first()).toBeVisible();
  const asked: string[] = [];
  page.on('request', request => {
    if (request.url().includes('/api/listings/top')) asked.push(request.url());
  });
  await page.getByLabel('Max price (€)').first().pressSequentially('900000', { delay: 40 });
  await expect.poll(() => asked.length).toBe(1);
  await page.waitForTimeout(600);
  expect(asked).toHaveLength(1);
  expect(asked[0]).toContain('max_price=900000');
});
