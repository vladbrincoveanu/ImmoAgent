import { test, expect } from '@playwright/test';
import { MongoClient } from 'mongodb';

/** The /coop/private rubric: co-op flats passed on directly by sitting tenants.
 *
 * Seeds its own fixtures — the local DB has no private-transfer rows, so every
 * assertion here would otherwise pass against an empty list and prove nothing.
 * The two negative fixtures are the point of the page: a builder-direct co-op
 * unit and an ordinary rental with a kitchen Ablöse must BOTH stay out. */
const URI = process.env.MONGODB_URI || 'mongodb://localhost:27017/immo';
const FIXTURE_PREFIX = 'https://fixture.invalid/coop-private/';

function doc(suffix: string, extra: Record<string, unknown>) {
  return {
    url: FIXTURE_PREFIX + suffix,
    image_url: '/vienna-small.webp',
    title: `Fixture Weitergabe ${suffix}`,
    address: `Weitergabegasse ${suffix}, 1100 Wien`,
    bezirk: '1100',
    rooms: 3,
    area_m2: 68,
    price_total: 890,
    url_is_valid: true,
    listing_status: 'active',
    processed_at: Math.floor(Date.now() / 1000),
    ...extra,
  };
}

let client: MongoClient;

test.beforeAll(async ({ request }) => {
  client = new MongoClient(URI);
  await client.connect();
  const listings = client.db('immo').collection('listings');
  await listings.deleteMany({ url: { $regex: '^' + FIXTURE_PREFIX } });
  const { insertedIds } = await listings.insertMany([
    doc('transfer-a', {
      coop_kind: 'private_transfer',
      monthly_rent_eur: 890,
      own_funds: 7800,
      is_genossenschaft: true,
      coop_source: 'willhaben',
      description: 'Genossenschaftswohnung, Nachmieter gesucht, Ablöse VB.',
      first_seen_at: '2026-07-30T09:00:00Z',
    }),
    doc('missing-image', { coop_kind: 'private_transfer', image_url: '  ' }),
    doc('reserved', { coop_kind: 'private_transfer', transfer_status: 'reserved', monthly_rent_eur: 890 }),
    doc('transfer-b', {
      coop_kind: 'private_transfer',
      price_total: 19000,
      is_genossenschaft: true,
      coop_source: 'willhaben',
      description: 'Geförderte Wohnung weiterzugeben, Eigenmittelanteil übernehmen.',
      first_seen_at: '2026-07-30T08:00:00Z',
    }),
    // Builder-direct co-op: belongs on /coop, never here.
    doc('builder-direct', {
      is_genossenschaft: true,
      buyable: false,
      coop_source: 'bautraeger_direct',
      description: 'Genossenschaftswohnung über Bauträger, Vergabe per Wohnticket.',
    }),
    // The classic false positive: an Ablöse with no co-op involvement.
    doc('kitchen-abloese', {
      description: 'Freifinanzierte Wohnung, Küche gegen Ablöse zu übernehmen.',
    }),
  ]);
  // A confirmed reservation clears any earlier default feed, including an empty one.
  expect((await request.post('/api/listings/' + insertedIds[2] + '/check')).status()).toBe(404);
});

test.afterAll(async () => {
  await client.db('immo').collection('listings')
    .deleteMany({ url: { $regex: '^' + FIXTURE_PREFIX } });
  await client.close();
});

test('/coop/private lists only private transfers', async ({ page }) => {
  await page.goto('/coop/private');
  await expect(page.getByTestId('coop-private-page')).toBeVisible();

  const titles = await page.getByTestId('private-title').allTextContents();
  const joined = titles.join(' | ');
  expect(joined).toContain('transfer-a');
  expect(joined).toContain('transfer-b');
  expect(joined).not.toContain('reserved');
  await expect(page.getByTestId('private-item').filter({ hasText: 'transfer-a' }).getByTestId('private-rent')).toContainText('€890');
  await expect(page.getByTestId('private-item').filter({ hasText: 'transfer-b' }).getByTestId('private-rent')).toHaveText('Rent on request');
  const noPhoto = page.getByTestId('private-item').filter({ hasText: 'missing-image' });
  await expect(noPhoto.getByRole('link').first()).toHaveAttribute('href', FIXTURE_PREFIX + 'missing-image');
  await expect(noPhoto.locator('img')).toHaveCount(0);
  // The two that must never appear.
  expect(joined).not.toContain('builder-direct');
  expect(joined).not.toContain('kitchen-abloese');
});

test('Ask Muse keeps the transfer ad and instructions together if clipboard access is blocked', async ({ page }) => {
  await page.addInitScript(() => Object.defineProperty(navigator, 'clipboard', { value: undefined }));
  await page.goto('/coop/private?q=transfer-');
  const offers = page.getByTestId('private-item');
  await offers.filter({ hasText: 'transfer-b' }).getByRole('button', { name: 'Ask Muse' }).click();
  const dialog = page.getByRole('dialog', { name: 'Ask Muse' });
  await expect(dialog.getByLabel('Instructions for Muse')).toHaveValue(/outgoing tenant/);
  await dialog.getByLabel('Instructions for Muse').fill('Ask what the monthly rent is.');
  await dialog.getByRole('button', { name: 'Copy & open Muse' }).click();
  await expect(dialog.getByLabel('Full request to copy')).toHaveValue(
    'Ask what the monthly rent is.\n\n1100 Wien · 3 rooms · 68 m²\n' + FIXTURE_PREFIX + 'transfer-b');
  await expect(dialog.getByRole('link', { name: 'Muse', exact: true })).toHaveAttribute('href', 'https://muse.ai/');
  expect(page.context().pages()).toHaveLength(1);
  await page.keyboard.press('Escape');
  await offers.filter({ hasText: 'transfer-a' }).getByRole('button', { name: 'Ask Muse' }).click();
  await expect(dialog.getByLabel('Instructions for Muse')).toHaveValue(/outgoing tenant/);
  await expect(dialog).toContainText('€890 / month');
  await expect(dialog.getByRole('link').first()).toHaveAttribute('href', FIXTURE_PREFIX + 'transfer-a');
});

test('newest transfer sorts first — the only part of an FCFS feed that matters',
  async ({ page }) => {
    await page.goto('/coop/private');
    const titles = await page.getByTestId('private-title').allTextContents();
    const a = titles.findIndex((t) => t.includes('transfer-a'));
    const b = titles.findIndex((t) => t.includes('transfer-b'));
    expect(a).toBeGreaterThanOrEqual(0);
    expect(b).toBeGreaterThanOrEqual(0);
    expect(a).toBeLessThan(b);
  });

test('search matches the ad body, not just the title', async ({ page }) => {
  // "Eigenmittelanteil" appears ONLY in transfer-b's description. A title-only
  // search would return nothing here, which is the bug this guards.
  await page.goto('/coop/private?q=Eigenmittelanteil');
  const titles = await page.getByTestId('private-title').allTextContents();
  expect(titles.join(' | ')).toContain('transfer-b');
  expect(titles.join(' | ')).not.toContain('transfer-a');
});

test('search escapes regex metacharacters instead of exploding', async ({ page }) => {
  await page.goto('/coop/private?q=' + encodeURIComponent('(a+)+$'));
  // Renders an empty state rather than 500ing or hanging on backtracking.
  await expect(page.getByTestId('coop-private-page')).toBeVisible();
  await expect(page.getByTestId('private-empty')).toBeVisible();
});

test('district filter narrows the list', async ({ page }) => {
  await page.goto('/coop/private?bezirk=1210');
  await expect(page.getByTestId('private-empty')).toBeVisible();
});

test('private transfers sort by verified rent, with unpriced transfers last', async ({ page }) => {
  await page.goto('/coop/private?q=transfer-&sort=capital');
  const sort = page.getByRole('combobox', { name: 'Sort results' });
  await expect(sort).toHaveValue('newest');
  await expect(sort.locator('option[value=capital]')).toHaveCount(0);
  await sort.selectOption('rent');
  await expect(page).toHaveURL(/sort=rent/);
  const offers = page.getByTestId('private-item');
  await expect(offers).toHaveCount(2);
  await expect(offers.first()).toContainText('transfer-a');
  await expect(offers.first().getByTestId('coop-capital')).toHaveText('€7,800 upfront');
  await expect(offers.last().getByTestId('coop-capital')).toHaveCount(0);
  await expect(offers.last().getByTestId('private-rent')).toHaveText('Rent on request');
  await expect(page.getByTestId('private-filter-q')).toHaveValue('transfer-');
});
