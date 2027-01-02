import { expect, test, type Page } from '@playwright/test';
import { coopOffers, purchases, seedListings } from './listings-fixture';

seedListings(() => [...purchases(), ...coopOffers()]);

const quick = (page: Page) => page.locator('.quick-filters');
const district = (page: Page) => quick(page).getByLabel('District');
const price = (page: Page) => quick(page).getByLabel('Max price (€)');
const header = (page: Page, name: string) => page.locator('#site-links').getByRole('link', { name, exact: true });

// A form sent before the page is interactive works, but the browser cannot remember it yet.
const interactive = (page: Page) => page.waitForFunction(() => Object.keys(document.querySelector('.coop-actions a') ?? {}).some(key => key.startsWith('__reactProps')));

async function choose(page: Page) {
  await page.goto('/dashboard');
  await district(page).selectOption('1010');
  await price(page).fill('900000');
  await expect(page).toHaveURL(/district=1010&max_price=900000$/);
}

test('the last filters are back in the list and on the map, also in a new browser window', async ({ page, browser, baseURL }) => {
  await choose(page);
  // What the browser keeps on disk, without the session's history or cookies.
  const { origins } = await page.context().storageState();
  const later = await browser.newContext({ baseURL, storageState: { origins, cookies: [] } });
  try {
    const back = await later.newPage();
    const searches: string[] = [];
    back.on('request', request => { if (/\/api\/listings\/(top|map)/.test(request.url())) searches.push(request.url()); });
    await back.goto('/dashboard?utm_source=newsletter');
    await expect(district(back)).toHaveValue('1010');
    await expect(price(back)).toHaveValue('900000');
    await expect(back.locator('.listing-card').first()).toBeVisible();
    await expect(back).toHaveURL(/\?utm_source=newsletter&district=1010&max_price=900000$/);
    await back.goto('/dashboard/map');
    await expect(back).toHaveURL(/\/dashboard\/map\?district=1010&max_price=900000$/);
    await expect.poll(() => searches.some(url => url.includes('/map?'))).toBe(true);
    // No search ran without the filters first.
    expect(searches.filter(url => !url.includes('district=1010'))).toEqual([]);

    // Moving within the site loads no new document.
    await back.goto('/mcp');
    await header(back, 'Listings').click();
    await expect(back).toHaveURL(/\/dashboard\?district=1010&max_price=900000$/);
    await expect(district(back)).toHaveValue('1010');
  } finally {
    await later.close();
  }
});

test('a link shows its own search and never replaces the remembered one', async ({ page }) => {
  await choose(page);
  await page.goto('/dashboard?district=1020');
  await expect(district(page)).toHaveValue('1020');
  await expect(price(page)).toHaveValue('');
  await page.goto('/dashboard');
  await expect(district(page)).toHaveValue('1010');
  await expect(price(page)).toHaveValue('900000');
});

test('reset filters stay reset', async ({ page }) => {
  await choose(page);
  await page.getByRole('button', { name: 'Open filters' }).click();
  await page.getByRole('button', { name: 'Reset', exact: true }).click();
  await page.getByRole('button', { name: 'Apply filters' }).click();
  await expect(page).toHaveURL(/\/dashboard$/);
  await page.goto('/mcp');
  await page.goto('/dashboard');
  await expect(price(page)).toBeEnabled();
  await expect(price(page)).toHaveValue('');
  await expect(page).toHaveURL(/\/dashboard$/);
});

test('applying the filters of a link unchanged keeps the remembered ones, a search on the front page replaces them', async ({ page }) => {
  await choose(page);
  await page.goto('/dashboard?district=1010');
  await page.getByRole('button', { name: 'Open filters' }).click();
  await page.getByRole('button', { name: 'Apply filters' }).click();
  await page.goto('/dashboard');
  await expect(price(page)).toHaveValue('900000');
  await page.goto('/');
  const search = page.getByRole('search', { name: 'Homes for sale' });
  // The preset budget is not the visitor's own choice.
  await search.getByRole('button').click();
  await expect(page).toHaveURL(/\/dashboard\?max_price=\d+/);
  await page.goto('/dashboard');
  await expect(price(page)).toHaveValue('900000');
  await page.goto('/');
  await search.getByLabel('District').selectOption('1020');
  await search.getByRole('button').click();
  await expect(page).toHaveURL(/\/dashboard\?district=1020&max_price=\d+$/);
  const chosen = page.url();
  await page.goto('/dashboard');
  await expect(page).toHaveURL(chosen);
});

test('a look at the co-op map keeps the purchase filters', async ({ page }) => {
  const coops = page.getByRole('button', { name: /co-op/i }).first();
  // A linked rent limit is no purchase budget, with or without a remembered search.
  await page.goto('/dashboard/map?genossenschaft=true&max_price=900');
  await expect(coops).toBeVisible();
  await expect(header(page, 'Listings')).toHaveAttribute('href', '/dashboard');
  await coops.click();
  await expect(page).toHaveURL(/\/dashboard\/map$/);
  await page.goto('/dashboard?lift=true');
  await price(page).fill('900000');
  await expect(page).toHaveURL(/max_price=900000&lift=true$/);
  await page.goto('/dashboard/map');
  await coops.click();
  await expect(page).toHaveURL(/genossenschaft=true/);
  await coops.click();
  await expect(page).toHaveURL(/\/dashboard\/map\?max_price=900000&lift=true$/);
  await page.goto('/dashboard/map?genossenschaft=true&max_price=900');
  await coops.click();
  await expect(page).toHaveURL(/\/dashboard\/map\?max_price=900000&lift=true$/);
});

test('the co-op search comes back until it is reset', async ({ page }) => {
  await page.goto('/coop');
  await interactive(page);
  await page.getByTestId('filter-bezirk').selectOption('1100');
  await page.getByTestId('filter-apply').click();
  await expect(page).toHaveURL(/bezirk=1100/);
  await page.goto('/coop?q=nothing-like-this&bezirk=1220&rent_max=900.00');
  await expect(page.getByTestId('filter-bezirk')).toHaveValue('1220');
  // Sending the link's search unchanged keeps the visitor's own.
  await interactive(page);
  const link = page.url();
  await page.getByTestId('filter-apply').click();
  await expect(page).not.toHaveURL(link);
  await page.goto('/coop');
  await expect(page).toHaveURL(/\/coop\?bezirk=1100$/);
  await expect(page.getByTestId('filter-bezirk')).toHaveValue('1100');
  await page.goto('/mcp');
  await header(page, 'Co-op').click();
  await expect(page.getByTestId('filter-bezirk')).toHaveValue('1100');
  // Private transfers are a search of their own.
  await page.getByTestId('coop-tab-private').click();
  await expect(page).toHaveURL(/\/coop\/private$/);
  for (const reset of ['Reset', 'clear your filters']) {
    await page.goto('/coop?bezirk=1100');
    await interactive(page);
    await page.getByTestId('filter-q').fill('nothing-like-this');
    await page.getByTestId('filter-apply').click();
    await expect(page).toHaveURL(/nothing-like-this/);
    await interactive(page);
    await page.getByRole('link', { name: reset, exact: true }).click();
    await expect(page).toHaveURL(/\/coop$/);
    await page.reload();
    await expect(page.getByTestId('filter-bezirk')).toHaveValue('');
    await expect(page.getByTestId('filter-q')).toHaveValue('');
  }
});
