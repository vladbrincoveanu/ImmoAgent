import { expect, test, type Page } from '@playwright/test';

const home = {
  _id: '000000000000000000000001', title: 'Vienna flat', image_url: '/vienna-small.webp',
  source_enum: 'willhaben', url: 'https://fixture.invalid/home', bezirk: '1010', price_total: 400000,
  area_m2: 65, rooms: 2, score: 79, estimated_down_pct: 45, estimated_equity_eur: 180000,
  bank_score_confidence: 'high', coordinates: { lat: 48.21, lon: 16.37 }, coordinate_source: 'street',
};

test.beforeEach(async ({ page }) => {
  for (const path of ['map', 'top']) {
    await page.route('**/api/listings/' + path + '**', r => r.fulfill({ json: { listings: [home], total: 1, nextOffset: null } }));
  }
  await page.route('**/api/listings/' + home._id, r => r.fulfill({ json: home }));
});

async function chooseShare(page: Page, value: string) {
  await page.getByRole('button', { name: 'Open filters' }).click();
  await page.getByRole('dialog').getByTestId('ltv-filter').selectOption(value);
  await page.getByRole('button', { name: 'Apply filters' }).click();
}

test('the buyer’s cash sets the loan in the list, the opened listing and the map', async ({ page }) => {
  await page.goto('/dashboard?sort=price_asc');
  const card = page.getByRole('article').filter({ hasText: home.title });
  await expect(card).toContainText('€86,069 cash');
  await page.getByLabel('Cash you have (€)').fill('145205');
  await expect(card).toContainText('75% loan · €100,000 down');
  await expect(card).toContainText('€145,205 cash');
  await card.getByRole('link').click();
  await expect(page.getByTestId('financing-estimate')).toContainText('Loan€300,000');
  // The full page gets this home's loan, and the highest share for the way back. Never the cash itself.
  await expect(page.getByRole('link', { name: 'Full page' })).toHaveAttribute('href', /\?(?!.*max_equity).*ltv=75&rate=4\.3&max_ltv=90$/);
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.getByRole('button', { name: 'Share listing' }).click();
  await expect(page.getByRole('button', { name: 'Link copied' })).toBeVisible();
  expect(await page.evaluate(() => navigator.clipboard.readText()))
    .not.toMatch(/145205|ltv=75|max_ltv/);
  await page.keyboard.press('Escape');
  await page.getByRole('link', { name: 'Map', exact: true }).click();
  await expect(page.getByTestId('map-financing').first()).toContainText('75% loan · €145,205 cash');
});

test('a closest match keeps the loan of its card when opened', async ({ page }) => {
  let match: object = home;
  await page.route('**/api/listings/top**', r => r.fulfill({ json: {
    listings: r.request().url().includes('min_year') ? [] : [match], total: 1, nextOffset: null } }));
  await page.goto('/dashboard?max_equity=145205&min_year=2020');
  await expect(page.getByRole('heading', { name: 'Closest matches' })).toBeVisible();
  const card = page.getByRole('article').filter({ hasText: home.title });
  await expect(card).toContainText('75% loan');
  await card.getByRole('link').click();
  await expect(page.getByTestId('financing-estimate')).toContainText('Loan€300,000');
  await expect(page.getByRole('link', { name: 'Show on map' })).toHaveAttribute('href', /max_equity=145205/);

  // A cash limit would hide a home with an unclear price from the map.
  match = { ...home, package_eur: null };
  await page.goto('/dashboard?max_equity=145205&min_year=2020');
  await expect(card).toContainText('Full price unknown');
  await card.getByRole('link').click();
  await expect(page.getByRole('link', { name: 'Show on map' })).toHaveAttribute('href', /^(?!.*max_equity)/);
});

test('fees-only financing overrides the generic equity gate across cards, detail and map', async ({ page }) => {
  await page.goto('/dashboard');
  await chooseShare(page, '100');
  await page.getByRole('button', { name: 'Open filters' }).click();
  await page.getByLabel('Fees & charges (%)').fill('11');
  await page.getByRole('dialog').getByLabel('Cash you have (€)').fill('44000');
  await page.getByRole('button', { name: 'Apply filters' }).click();
  await expect(page.getByRole('article').filter({ hasText: home.title }).getByTestId('listing-financing')).toContainText('€44,000 cash (fees only)');
  await page.getByText('Vienna flat').click();
  const panel = page.getByTestId('financing-estimate');
  await expect(panel).toContainText('100% LTV');
  await expect(panel).toContainText('Loan€400,000');
  await expect(panel).toContainText('Down payment€0');
  await expect(panel).toContainText('Cash needed€44,000');
  await expect(page.getByTestId('investment-metrics-panel')).toHaveCount(0);
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Open filters' }).click();
  await page.getByLabel('Fees & charges (%)').fill('8');
  await page.getByRole('button', { name: 'Apply filters' }).click();
  // Lower fees leave more of the same cash for the price.
  await expect(page.getByTestId('listing-financing')).toContainText('97% loan · €12,000 down');
  await page.getByRole('link', { name: 'Map', exact: true }).click();
  await expect(page).toHaveURL(/ltv=100/);
  await expect(page.getByTestId('map-financing').first()).toContainText('97% loan · €44,000 cash');
  await page.getByTestId('filters-btn').click();
  await page.getByRole('dialog').getByTestId('ltv-filter').selectOption('90');
  await page.getByRole('button', { name: 'Apply filters' }).click();
  await expect(page).not.toHaveURL(/ltv=/);
  await expect(page.getByText('No listings match your filters.')).toBeVisible();
});

test('financing starts at 90% LTV and Auto restores the bank estimate', async ({ page }) => {
  await page.goto('/dashboard');
  const card = page.getByRole('article').filter({ hasText: home.title });
  // Refresh replaces the server-rendered inventory with the mocked home.
  await page.getByRole('button', { name: 'Refresh' }).click();
  await expect(card.getByTestId('listing-financing')).toContainText('90% loan · €40,000 down');
  await expect(card.getByTestId('listing-financing')).toContainText('€86,069 cash');
  await card.click();
  await expect(page.getByTestId('financing-estimate')).toContainText('90% LTV');
  await page.keyboard.press('Escape');
  await page.goto('/dashboard/map?district=1010');
  await expect(page.getByTestId('map-financing').first()).toContainText('90% loan · €86,069 cash');
  await page.goto('/dashboard');
  await page.getByRole('button', { name: 'Refresh' }).click();
  await expect(card).toBeVisible();
  await chooseShare(page, '');
  await expect(page).toHaveURL(/\?ltv=auto$/);
  await page.reload();
  await expect(page.locator('.listing-card')).toContainText('~45% down payment');
  await chooseShare(page, '90');
  await expect(page).toHaveURL(/\/dashboard$/);
});

test('mobile draft and reset preserve explicit zero fees without a division by zero', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/dashboard');
  await page.getByRole('button', { name: 'Open filters' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByTestId('ltv-filter').selectOption('100');
  await dialog.getByLabel('Fees & charges (%)').fill('0');
  await dialog.getByRole('button', { name: 'Apply filters' }).click();
  // The server-rendered page may still show real inventory while the mocked response loads.
  await expect(page.getByRole('article').filter({ hasText: home.title }).getByTestId('listing-financing')).toContainText('€0 cash');
  await page.getByText('Vienna flat').click();
  await expect(page.getByTestId('investment-metrics-panel')).toHaveCount(0);
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Open filters' }).click();
  await dialog.getByRole('button', { name: 'Reset' }).click();
  await dialog.getByRole('button', { name: 'Apply filters' }).click();
  await expect(page).not.toHaveURL(/ltv=|fees_pct=/);
});
