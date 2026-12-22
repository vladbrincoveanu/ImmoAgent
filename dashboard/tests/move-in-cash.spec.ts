import { expect, test } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { moveInTotal } from '../lib/move-in-costs';
import { seedListings } from './listings-fixture';

const marker = 'Cash ' + randomUUID();
const offer = (street: string, costs: object) => ({
  title: street, url: 'https://fixture.invalid/coop/' + randomUUID(), builder_url: 'https://www.gesiba.at/' + randomUUID(),
  coop_source: 'bautraeger_direct', source_enum: 'genossenschaft', is_genossenschaft: true, buyable: false, bautraeger: marker,
  bezirk: '1220', address: street + ', 1220 Wien', rooms: 2, area_m2: 60, price_total: 630.18, url_is_valid: true, processed_at: Date.now() / 1000, ...costs });
const offers = [
  offer('Aspernstraße 1', { own_funds: 6662.91, abloese_eur: 9817 }),
  offer('Aspernstraße 2', { own_funds: 4000, deposit_months: 3, abloese_eur: 0 }),
  offer('Aspernstraße 3', { own_funds: 6662.91 }),
  offer('Aspernstraße 4', { deposit_eur: 1890.54 }),
  offer('Aspernstraße 5', {}),
];
seedListings(() => offers);

test('a cash limit counts the deposit and Ablöse, and names what an ad leaves out', async ({ page }) => {
  const search = '/coop?q=' + encodeURIComponent(marker);
  const found = () => page.getByTestId('coop-address').allTextContents().then(rows => rows.map(row => row.at(-1)).sort().join(''));
  await page.goto(search);
  await expect(page.getByTestId('coop-item')).toHaveCount(5);
  await expect(page.getByTestId('coop-move-in')).toHaveCount(0);

  await page.getByLabel('Cash to move in (€)').fill('10000');
  await page.getByLabel('Cash to move in (€)').press('Enter');
  await expect(page).toHaveURL(/capital_max=10000/);
  // The contribution of flat 1 fits, but its Ablöse does not. Flat 5 states nothing to compare.
  await expect(page.getByTestId('coop-item')).toHaveCount(3);
  expect(await found()).toBe('234');
  const cost = (street: string) => page.getByTestId('coop-item').filter({ hasText: street }).getByTestId('coop-move-in');
  await expect(cost('Aspernstraße 2')).toHaveText('€5,891 to move in');
  await expect(cost('Aspernstraße 3')).toHaveText('€6,663 so farAsk about deposit and Ablöse');
  await expect(cost('Aspernstraße 4')).toHaveText('€1,891 so farAsk about contribution and Ablöse');
  await expect(page.locator('.coop-cash-note')).toContainText('Many ads leave some out');

  // The database and the card use the same sums, down to the cent.
  for (const [i, row] of offers.slice(0, 4).entries()) {
    const total = Math.round(moveInTotal(row).stated * 100) / 100;
    await page.goto(search + '&capital_max=' + total);
    expect(await found()).toContain(String(i + 1));
    await page.goto(search + '&capital_max=' + (total - .01).toFixed(2));
    expect(await found()).not.toContain(String(i + 1));
  }
});
