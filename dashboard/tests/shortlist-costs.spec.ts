import { expect, test, type Page } from '@playwright/test';
import { MongoClient } from 'mongodb';
import { purchases, seedListings } from './listings-fixture';

const [a, b, , d, e] = purchases();
const bill = { monthly_charges_eur: 307.23, betriebskosten: 200, ruecklage_eur_month: 100 };
const homes = [
  { ...a, title: 'Agent flat', ...bill },
  // €288,000 and a compulsory €12,000 parking space make a €300,000 package.
  { ...b, title: 'Direct flat', price_total: 288000, price_history: [],
    purchase_description: 'Provisionsfrei. Verpflichtend Stellplatz € 12.000. Gesamtkaufpreis: € 300.000.' },
  { ...d, title: 'Unclear flat', purchase_description: 'Zzgl. verpflichtendem Stellplatz.' },
  { ...e, title: 'Investor flat', purchase_description: 'Nettopreis für Anleger' },
];
seedListings(() => homes);

const card = (page: Page, title: string) => page.getByRole('article').filter({ hasText: title });
async function expectCosts(page: Page) {
  // 90% loan at 4.3% over 30 years: €1,336.15 a month, plus the €307.23 bill once.
  await expect(card(page, 'Agent flat')).toContainText('Est. cash needed: €64,573');
  await expect(card(page, 'Agent flat')).toContainText('Est. monthly cost: €1,643');
  await expect(card(page, 'Agent flat')).toContainText('an assumed 3.6% agent commission. Monthly cost includes the advertised monthly bill.');
  // 70 m² without stated costs: €175 running costs and €84 reserve.
  await expect(card(page, 'Direct flat')).toContainText('Est. cash needed: €53,773');
  await expect(card(page, 'Direct flat')).toContainText('Est. monthly cost: €1,595');
  await expect(card(page, 'Direct flat')).toContainText('€300,000 with required extras.');
  await expect(card(page, 'Direct flat')).toContainText('no agent commission. Monthly cost includes estimated running costs and an estimated reserve.');
  for (const title of ['Unclear flat', 'Investor flat']) {
    await expect(card(page, title)).toContainText('Cash and monthly cost unavailable. The total price is not confirmed.');
    await expect(card(page, title)).not.toContainText('Est.');
  }
}

test('saved and shared homes show the cash and monthly cost of the plain detail page', async ({ page, browser, baseURL }) => {
  const client = await MongoClient.connect(process.env.MONGODB_URI || 'mongodb://127.0.0.1:27017/immo');
  const rows = await client.db('immo').collection('listings').find({ url: { $in: homes.map(home => home.url) } }).toArray()
    .finally(() => client.close());
  const ids = homes.map(home => String(rows.find(row => row.url === home.url)!._id));
  await page.addInitScript(saved => localStorage.setItem('immo-buyer-list',
    JSON.stringify({ saved, hidden: [], notes: { [saved[0]]: 'Private visit' } })), ids);
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);

  // Cash settings in the address change neither the figures nor the shared link.
  await page.goto('/dashboard/shortlist?max_equity=200000&ltv=60&rate=9');
  await expectCosts(page);
  await expect(page.getByLabel('Private note').first()).toHaveValue('Private visit');
  await page.getByRole('button', { name: 'Share shortlist' }).click();
  await expect(page.getByText('Link copied')).toBeVisible();
  const link = new URL(await page.evaluate(() => navigator.clipboard.readText()));
  expect(link.pathname + link.search + link.hash).toBe('/dashboard/shortlist#' + ids.join(','));

  const guest = await browser.newContext({ baseURL });
  try {
    const second = await guest.newPage();
    await second.goto('/dashboard/shortlist' + link.hash);
    await expect(second.getByRole('heading', { name: 'Shared shortlist' })).toBeVisible();
    await expectCosts(second);
    await expect(second.getByLabel('Private note')).toHaveCount(0);
    await expect(second.getByText('Private visit')).toHaveCount(0);
    expect(await second.evaluate(() => localStorage.getItem('immo-buyer-list'))).toBeNull();

    for (const [i, cash, monthly] of [[0, '€64,573', '€1,643/mo'], [1, '€53,773', '€1,595/mo']] as const) {
      await second.goto('/dashboard/listings/' + ids[i]);
      await expect(second.getByTestId('financing-estimate')).toContainText('Cash needed' + cash);
      await expect(second.getByTestId('financing-estimate')).toContainText(monthly);
    }
    await second.goto('/dashboard/listings/' + ids[2]);
    await expect(second.getByRole('heading', { name: 'Before you make an offer' })).toBeVisible();
    await expect(second.getByTestId('financing-estimate')).toHaveCount(0);
  } finally { await guest.close(); }
});
