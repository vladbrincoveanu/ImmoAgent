import { createHash, randomBytes } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { MongoClient, ObjectId, type Document } from 'mongodb';
import { proTest } from './pro-fixture';

const marker = 'Vienna feedback ' + new ObjectId();
const geo = 'https://www.gesiba.at/immobilien/wohnungen/';
const rent = { is_genossenschaft: true, buyable: false, coop_source: 'bautraeger_direct', bautraeger: 'GESIBA',
  rooms: 2.5, area_m2: 65, price_total: 950, own_funds: 0, special_features: ['Balkon'] };
const sale = { price_total: 360000, area_m2: 60, rooms: 3, score: 90, estimated_down_pct: 20,
  bank_score_confidence: 'high', source_enum: 'willhaben', image_url: '/vienna-small.webp' };
let client: MongoClient;

test.beforeAll(async ({ baseURL }) => {
  test.skip(!baseURL?.includes('localhost'), 'isolated local listings only');
  client = await MongoClient.connect(process.env.MONGODB_URI || 'mongodb://127.0.0.1:27017/immo');
  const ads: Document[] = [
    { ...rent, builder_url: geo + 'detail?objektnummer=010001418110016', address: 'Praterstraße 1, 1020 Wien' },
    { ...rent, builder_url: geo + 'wien/wohnung-010001418110016', address: '1020 Wien' },
    { ...rent, builder_url: geo + 'detail?objektnummer=010001418110017', price_total: 957 },
    { ...rent, own_funds: 1 }, { ...rent, own_funds: null },
    ...Array.from({ length: 10 }, (_, i) => ({ ...sale, price_total: 360000 + i })),
    { ...sale, address: 'Praterstraße 19', title: 'Pool penthouse', description: 'Befristet vermietet.', price_total: 210000, area_m2: 140,
      price_history: [{ price_total: 625000 }] },
    { ...sale, address: 'Praterstraße 19', title: 'Pool loft', price_total: 210000, area_m2: 70 },
    { ...sale, title: 'Low unit price', price_total: 180000, area_m2: 120 },
    { ...sale, title: 'GOLDENER PHÖNIX | Pool', address: 'Wien, 02. Bezirk', price_total: 391828, area_m2: 244.79 },
    { ...sale, title: 'GOLDENER PHÖNIX | Skyline', address: 'Wien, 02. Bezirk', price_total: 391828, area_m2: 269.28 },
    { ...sale, title: 'Project A', parent_project_id: 120, price_total: 469990, area_m2: 90 },
    { ...sale, title: 'Project B', parent_project_id: 120, price_total: 469990, area_m2: 72 },
    { ...sale, title: 'Different building', parent_project_id: 121, price_total: 469990, area_m2: 65 },
    { ...sale, title: 'PROVISIONSFREI | Flat', address: '1020 Wien', price_total: 350000, area_m2: 65 },
    { ...sale, title: 'PROVISIONSFREI | Loft', address: '1020 Wien', price_total: 350000, area_m2: 58 },
  ];
  await client.db('immo').collection('listings').insertMany(ads.map((ad, i) => ({
    ...ad, marker, bezirk: '1020', title: (ad.title ?? 'Flat ' + i) + ' ' + marker,
    url: 'https://example.invalid/' + new ObjectId(), processed_at: Math.floor(Date.now() / 1000) - 60 + i,
  })));
});

test.afterAll(async () => {
  await client?.db('immo').collection('listings').deleteMany({ marker });
  await client?.db('immo').collection('alert_subscriptions').deleteMany({ pro_reservation: marker });
  await client?.db('immo').collection('mcp_seats').deleteOne({ reservation: marker });
  await client?.close();
});

test('one addressed GESIBA offer per object number, including sorted counts', async ({ page }) => {
  await page.goto('/coop?q=' + encodeURIComponent(marker) + '&sort=rent');
  await expect(page.getByTestId('coop-count')).toHaveText('4 matches');
  await expect(page.getByTestId('coop-item')).toHaveCount(4);
  await expect(page.getByText('Praterstraße 1', { exact: true })).toBeVisible();
  await expect(page.getByTestId('coop-rent').last()).toContainText('957');
});

test('the exact budget intersects buckets, includes zero upfront and excludes undisclosed costs', async ({ page }) => {
  await page.goto('/coop?q=' + encodeURIComponent(marker) + '&rent=750-999&rent_max=950&capital_max=0');
  await expect(page.getByTestId('coop-count')).toHaveText('1 match');
  await expect(page.getByTestId('coop-address')).toContainText('Praterstraße 1');
  await expect(page.getByRole('button', { name: /Filters/ })).toHaveAttribute('aria-expanded', 'false');
  await expect(page.getByLabel('Max rent (€)')).toHaveValue('950');
  await expect(page.getByLabel('Cash to move in (€)')).toHaveValue('0');
  await page.getByLabel('Max rent (€)').fill('949');
  await page.getByTestId('filter-apply').click();
  await expect(page.getByTestId('coop-empty')).toBeVisible();
});

test('the sample email fits the chosen ranges and exact limits', async ({ page }) => {
  await page.goto('/alerts?feed=builder&district=1020&rooms=1&area=0-50&rent=0-500&capital=5000-9999');
  const example = page.getByRole('figure').filter({ hasText: 'Sample email' });
  await expect(page.getByTestId('alert-summary')).toContainText('1 room · up to 50 m²');
  await expect(example).toContainText('1 Zimmer · 50 m² · €500 Miete');
  await expect(example).toContainText('Finanzierungsbeitrag: 5000 €');
  await page.goto('/alerts?feed=builder&rent=1000-&rent=750-999&rent_max=800&capital_max=0');
  await expect(example).toContainText('€800 Miete');
  await expect(example).toContainText('Finanzierungsbeitrag: 0 €');
});

test('a filtered search survives the Pro prompt and opens an editable watch', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 800 });
  await page.goto('/coop?q=GESIBA&bezirk=1020&rooms_min=3&area_max=70&rent_max=950&capital_max=0&feature=Balkon&rent=750-999');
  await page.getByRole('link', { name: /Co-op alerts/ }).click();
  const summary = page.getByTestId('alert-summary');
  for (const term of ['1020', 'GESIBA', '3 rooms', '70 m²', '€950', '€0', 'Balcony', '€750–999']) {
    await expect(summary).toContainText(term);
  }
  await expect(page.getByText('Sample email')).toBeInViewport();
  await page.getByRole('link', { name: 'Edit search' }).click();
  await expect(page.getByLabel('Max rent (€)')).toHaveValue('950');
  await expect(page.getByLabel('Cash to move in (€)')).toHaveValue('0');
  await expect(page.getByTestId('filter-bezirk')).toHaveValue('1020');
  expect(new URL(page.url()).searchParams.get('feature')).toBe('Balkon');
  await page.getByRole('link', { name: /Co-op alerts/ }).click();
  await expect(summary).toContainText('€950');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await expect(page.getByTestId('alert-form')).toHaveCount(0);
  await page.getByRole('link', { name: 'Explore Pro', exact: true }).click();
  await expect(page).toHaveURL(/mcp#access/);
  const key = 'immo_owner_' + randomBytes(32).toString('base64url');
  await client.db('immo').collection('mcp_seats').insertOne({
    reservation: marker, owner_hash: createHash('sha256').update(key).digest('hex'),
    state: 'active', paid_until: new Date(Date.now() + 120000),
  });
  await page.goto('/alerts');
  await expect(summary).toContainText('€950');
  await page.getByLabel('Management key').fill(key);
  await page.getByRole('button', { name: 'Open my alerts' }).click();
  await expect(page.getByTestId('alert-min-rooms')).toHaveValue('3');
  await expect(page.getByTestId('alert-min-rooms')).toHaveAttribute('step', '1');
  await page.getByText('Private transfers', { exact: true }).click();
  await expect(page.getByTestId('alert-form')).not.toContainText('Balcony');
  await page.getByTestId('alert-min-rooms').fill('2.5');
  await page.getByText('Developer offers', { exact: true }).click();
  await expect(page.getByTestId('alert-form')).toContainText('Offers must state each amount you limit');
  await expect(page.getByTestId('alert-min-rooms')).toHaveValue('2.5');
  await expect(page.getByTestId('alert-min-rooms')).toHaveAttribute('step', '0.5');
  await expect(page.getByTestId('alert-max-area')).toHaveValue('70');
  await expect(page.getByTestId('alert-max-price')).toHaveValue('950');
  await expect(page.getByTestId('alert-max-contribution')).toHaveValue('0');
  await page.getByTestId('alert-chatid').fill('-100123456');
  await page.getByTestId('alert-submit').click();
  await expect(page.getByTestId('alert-item')).toContainText('Balcony');
  const saved = await client.db('immo').collection('alert_subscriptions').findOne({ pro_reservation: marker });
  expect(saved).toMatchObject({ kind: 'mygewo', filters: {
    district: '1020', min_rooms: 2.5, max_area: 70, max_price: 950, max_contribution: 0,
    q: 'GESIBA', feature: ['Balkon'], rent: ['750-999'], strict_budget: true,
    ranges: { price_total: [{ min: 750, max: 999 }] },
  } });
  expect(saved?.filters.rounded_rooms).toBeUndefined();
});

test('deal labels account for the whole district even when a budget hides comparable homes', async ({ page, request }) => {
  const data = await (await request.get('/api/listings/top?district=1020&max_price=215000')).json();
  const homes = data.listings.filter((row: Document) => row.title.includes(marker));
  expect(homes).toHaveLength(2);
  expect(homes.filter((row: Document) => row.price_warning === 'project')).toHaveLength(1);
  expect(homes.map((row: Document) => row.title)).not.toContain('Pool penthouse ' + marker);
  expect(homes.find((row: Document) => row.title.startsWith('Low')).price_warning).toBe('low');
  await page.goto('/dashboard?district=1020&max_price=215000&include_indefinitely_rented=true&sort=area_desc');
  const card = page.getByRole('article').filter({ hasText: 'Pool penthouse ' + marker });
  await expect(card).toContainText('Possible project price');
  await expect(card).toContainText('fixed-term tenancy');
  await expect(card.getByRole('link')).toHaveAccessibleDescription(/Possible project price/);
  await expect(card).not.toContainText(/Great deal|Good deal/);
  await expect(card.getByTestId('price-drop-badge')).toHaveCount(0);

  // The same warning is visible on the card, in the dialog and on a direct link.
  await card.getByRole('link').click();
  const details = page.getByRole('region', { name: 'Details' });
  await expect(details.getByRole('region', { name: 'Before you make an offer' })).toContainText('Possible project price');
  await expect(details.getByRole('heading', { name: 'Apartment', exact: true })).toBeVisible();
  await expect(details.getByText(/points? assessed|of \d+ assessed/)).toBeHidden();
  await page.goto((await page.getByRole('link', { name: 'Full page' }).getAttribute('href'))!);
  await expect(page.getByRole('region', { name: 'Before you make an offer' })).toContainText('Possible project price');
});

proTest('project evidence is consistent across the list and map, without grouping unrelated flats', async ({ request }) => {
  for (const endpoint of ['top', 'map']) {
    const data = await (await request.get('/api/listings/' + endpoint + '?district=1020&sources=willhaben')).json();
    const rows = data.listings.filter((row: Document) => row.title.includes(marker));
    const distinct = rows.filter((row: Document) => /^(Different|PROVISIONSFREI)/.test(row.title));
    expect(distinct).toHaveLength(3);
    for (const row of distinct) expect(row.price_warning).toBeUndefined();
    const repeated = rows.filter((row: Document) => /^(Pool|Project)/.test(row.title));
    expect(repeated).toHaveLength(2);
    expect(repeated.find((row: Document) => row.title.startsWith('Pool')).unit_count).toBe(1);
    expect(repeated.find((row: Document) => row.title.startsWith('Project')).unit_count).toBe(2);
    for (const row of repeated) expect(row.price_warning).toBe('project');
    const low = rows.filter((row: Document) => row.title.startsWith('GOLDENER'));
    expect(low).toHaveLength(2);
    for (const row of low) expect(row.price_warning).toBe('low');
  }
});
