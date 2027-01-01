import { test, expect } from '@playwright/test';
import { MongoClient } from 'mongodb';
import { randomUUID } from 'node:crypto';
import { proTest } from './pro-fixture';

const uri = process.env.MONGODB_URI || 'mongodb://127.0.0.1:27017/immo';
const localDatabase = /^mongodb:\/\/(127\.0\.0\.1|localhost)[:/]/.test(uri);

test('a verified living area drives ranking, size filters and the detail price per m²', async ({ request, baseURL, page }) => {
  test.skip(!baseURL?.includes('localhost') || !localDatabase, 'isolated database only');
  const db = await MongoClient.connect(uri);
  const homes = db.db('immo').collection('listings');
  const run = randomUUID();
  const ad = { run, url: 'https://fixture.invalid/' + run, title: run, bezirk: '1190', rooms: 4, processed_at: Date.now() / 1000 };
  try {
    const { insertedId } = await homes.insertOne({ ...ad, property_id: 'derstandard:15279310',
      area_m2: 140.34, price_total: 1235700, price_per_m2: 8805, image_url: '/vienna-small.webp' });
    // At 112 m² these are comparable to the living area, outside the weighted area's ±15%.
    await homes.insertMany(Array.from({ length: 15 }, (_, i) =>
      ({ ...ad, url: ad.url + '/' + i, property_id: run + i, price_total: 1120000, area_m2: 112 })));
    const path = '/api/listings/top?district=1190&sort=score_desc';
    const { listings } = await (await request.post(path, { data: {} })).json();
    const home = listings.find((row: { _id: string }) => row._id === String(insertedId));
    expect(home.area_m2).toBe(124.71);
    expect(home.ranking.value.rate).toBeCloseTo(1235700 / 124.71);
    const large = await (await request.get(path + '&min_area=130')).json();
    expect(large.listings).not.toContainEqual(expect.objectContaining({ _id: String(insertedId) }));
    const url = '/api/listings/' + insertedId;
    const detail = await (await request.get(url)).json();
    expect(detail.price_per_m2).toBeCloseTo(1235700 / 124.71);
    for (const panel of ['comparables', 'zone-stats']) {
      const { this_listing } = await (await request.get(url + '/' + panel)).json();
      expect.soft(this_listing.price_per_m2, panel).toBe(9909);
    }
    await page.goto('/dashboard/listings/' + insertedId + '?ranking=location');
    await expect(page.getByText('124.71 m²', { exact: true })).toBeVisible();
  } finally {
    await homes.deleteMany({ run });
    await db.close();
  }
});

test('purchase living area uses corroborated measurements across publishers', async ({ request, baseURL }) => {
  test.skip(!baseURL?.includes('localhost') || !localDatabase, 'isolated database only');
  const db = await MongoClient.connect(uri);
  const homes = db.db('immo').collection('listings');
  const run = randomUUID();
  const cases: [Record<string, unknown>, number][] = [
    [{ property_id: 'derstandard:15279293' }, 94.38],
    [{ purchase_description: '94,38 m² Wohnnutzfläche • 7,54 m² Freifläche' }, 94.38],
    [{ description: 'Wohnfläche 94,38 m²', free_area_m2: 7.54 }, 94.38],
    [{ description: 'Balkon: 7,54 m²\nWohnfläche: 94,38 m²\nGewichtete Wohnfläche: 98,15 m²' }, 94.38],
    [{ description: 'Balkon – 7,54 m²\nWohnfläche 94,38 m²\nGewichtete Wohnfläche: 98,15 m²' }, 94.38],
    [{ description: 'Kellerabteil: 7,54 m² Wohnfläche 94,38 m² | Gewichtete Fläche 98,15 m²' }, 94.38],
    [{ description: 'Wohnfläche: 86,20 m² | Laut Nutzwertgutachten: 94,38 m² Wohnfläche | Gewichtete Fläche: 98,15 m²' }, 98.15],
    [{ description: 'Wohnfläche: 94,38 m²\nBalkon: 7,54 m²' }, 94.38],
    [{ purchase_area: { weighted_m2: 98.15, living_m2: 94.38 } }, 94.38],
    [{ purchase_area: { weighted_m2: 99, living_m2: 94.38 } }, 98.15],
    [{ description: 'Wohnfläche: 90.15 m2, Terrasse (32 m²)' }, 90.15],
    [{ description: 'Gewichtete Fläche 98,15 m² | Wohnfläche 86,20 m²' }, 86.2],
    [{ description: 'Nutzfläche: 94,38 m², Balkon 7,54 m²' }, 98.15],
    [{ description: 'Wohnfläche: 94,38 m². Gewichtete Wohnfläche: 99 m². Balkon: 7,54 m²' }, 98.15],
    [{ description: 'Wohnfläche 94,38 m² oder Wohnfläche 80 m², Terrasse 7,54 m²' }, 98.15],
    [{ description: 'Wohnungen von 56 bis 94,38 m² Wohnfläche, 7,54 m² Balkon' }, 98.15],
    [{ description: '95,61 m² reine Wohnfläche + eine 2,54 m² große Loggia' }, 95.61],
    [{ description: 'Wohnung mit ca. 90,23 m² Wohnfläche zzgl. ca. 9,13 m² Balkon + ca. 3,36 m² Loggia' }, 90.23],
    [{ description: 'Wohnung mit 94,38 m² Wohnfläche und einer 3,77 m² großen, hofseitigen Loggia' }, 94.38],
    [{ description: 'Wohnfläche: ca. 94,38 m² Nutzfläche: ca. 98,15 m² Loggia: ca. 3,77 m²' }, 94.38],
    [{ description: 'Wohnungen von 37 bis 100 m². Top 15 mit ca. 90,23 m² Wohnfläche zzgl. ca. 9,13 m² Balkon + ca. 3,36 m² Loggia' }, 90.23],
    [{ description: '94,38 m² Wohnfläche und eine 3,77 m² große, hofseitig ausgerichtete Loggia' }, 94.38],
    [{ description: 'Wohnfläche ca. 94,38\u00a0m², Loggia 3,77\u00a0m²' }, 94.38],
    [{ description: 'Garten von 12 bis 90,23 m². Wohnfläche: 90,23 m², Wohnfläche: 94,38 m², Loggia: 3,77 m²' }, 98.15],
    [{ description: '94,38 m² Wohnfläche, 3,77 m² Balkon' }, 98.15],
    [{ description: 'ca. 94 m² Wohnfläche, ca. 4 m² Loggia' }, 98.15],
    [{ description: '94,38 m² Wohnfläche, 3,77 m² Loggia, 5 m² Loggia' }, 98.15],
  ];
  try {
    const { insertedIds } = await homes.insertMany(cases.map(([evidence], i) => ({
      run, url: 'https://fixture.invalid/' + run + '/' + i, title: run + i, bezirk: '1190', rooms: 4,
      processed_at: Date.now() / 1000, area_m2: 98.15, price_total: 790700, price_per_m2: 790700 / 98.15, ...evidence,
    })));
    for (const [i, [, expected]] of cases.entries()) {
      const detail = await (await request.get('/api/listings/' + insertedIds[i])).json();
      expect.soft(detail.area_m2, String(i)).toBe(expected);
      expect.soft(detail.price_per_m2, String(i)).toBeCloseTo(790700 / expected);
    }
  } finally {
    await homes.deleteMany({ run });
    await db.close();
  }
});

proTest('commission and HWB filters agree across pagination, the drawer and the map', async ({ request, baseURL, page }) => {
  test.skip(!baseURL?.includes('localhost') || !localDatabase, 'isolated database only');
  const db = await MongoClient.connect(uri);
  const homes = db.db('immo').collection('listings');
  const run = randomUUID();
  const now = Math.floor(Date.now() / 1000);
  const ad = (suffix: string, extra: Record<string, unknown> = {}) => ({
    run, url: 'https://fixture.invalid/' + run + '/' + suffix, title: run + ' ' + suffix,
    bezirk: '1010', price_total: 360000, area_m2: 80, rooms: 3, year_built: 2012, score: 90,
    scores: { owner_occupier: extra.score ?? 90 }, processed_at: now, image_url: '/vienna-small.webp', address: 'Schottengasse ' + (suffix === 'excellent' ? '1' : suffix === 'Provisionsfrei' ? '2' : '3'), ...extra,
  });
  const criteria = 'district=1010&max_price=500000&min_rooms=3&min_area=70&min_year=2005';
  const query = criteria + '&commission_free=true&min_energy_class=B&sort=price_asc';
  try {
    const { insertedIds: ids } = await homes.insertMany([
      ad('Provisionsfrei', { source_enum: 'willhaben', hwb_value: 52, hwb_class_verified: true, is_provisionsfrei: false, energy_class: 'B', score: 61 }),
      ad('excellent', { price_total: 350000, source_enum: 'immo_kurier', hwb_value: 9, hwb_class_verified: true, maklerprovision_pct: 0, energy_class: 'A++', score: 62 }),
      ad('commission', { maklerprovision_pct: 3, energy_class: 'B' }),
      ad('unknown fee', { hwb_value: 14, energy_class: 'A+' }),
      ad('unknown energy', { is_provisionsfrei: true, fgee_value: 0.6 }),
      ad('poor grade', { is_provisionsfrei: true, energy_class: 'C' }),
      ad('old', { is_provisionsfrei: true, energy_class: 'B', processed_at: now - 3600 }),
      ad('old', { url: run + '/old-copy', maklerprovision_pct: 3, energy_class: 'D' }),
      ad('Nicht provisionsfrei', { energy_class: 'A' }),
      ad('legacy', { source_enum: 'willhaben', is_provisionsfrei: true, energy_class: 'A' }),
      ad('Provisionsfrei im Grünen', { description: 'Käufercourtage: 3 %', is_provisionsfrei: true, energy_class: 'B' }),
      ad('conflict', { address: 'Schottengasse 4', hwb_value: 2.95, hwb_class_verified: true, energy_class: 'B' }),
    ]);
    const results = async (filters: string, path = 'top') => {
      const response = await request.get('/api/listings/' + path + '?' + filters);
      expect(response.status()).toBe(200);
      return response.json();
    };
    const filtered = await results(query + '&limit=1');
    expect(filtered).toMatchObject({ inventoryTotal: 2, nextOffset: 1 });
    expect(filtered.listings[0]).toMatchObject({ _id: String(ids[1]), commission_free: true, hwb_grade: 'A++' });
    expect((await results(query + '&limit=1&offset=1')).listings[0]._id).toBe(String(ids[0]));
    expect((await results(criteria + '&commission_free=true')).inventoryTotal).toBe(3);
    expect((await results(criteria + '&min_energy_class=A%2B')).inventoryTotal).toBe(2);
    expect((await results(criteria + '&min_energy_class=A%2B%2B')).inventoryTotal).toBe(1);
    await page.goto('/dashboard/listings/' + ids[11]);
    await expect(page.getByText('Conflicting figures in the ad. Check the energy certificate.')).toBeVisible();
    const overview = page.getByRole('list', { name: 'Apartment overview' });
    await expect(overview).toContainText('80 m²');
    await expect(overview).not.toContainText('HWB');
    await page.goto('/dashboard/listings/' + ids[0]);
    await expect(overview.getByRole('listitem')).toHaveText(['3 rooms', '80 m²', 'HWB B', 'For sale']);
    expect((await results(query, 'map')).listings.map((row: { _id: string }) => row._id).sort()).toEqual([String(ids[0]), String(ids[1])].sort());

    expect(await (await request.get('/api/insights?' + query)).json()).toMatchObject({ total: 2 });
    expect(await (await request.get('/api/listings/' + ids[0])).json()).toMatchObject({
      commission_free: true, hwb_grade: 'B',
    });
    await page.goto('/dashboard?' + criteria + '&sort=price_asc&profile=owner_occupier');
    await page.getByRole('button', { name: 'Open filters' }).click();
    const drawer = page.getByRole('dialog');
    await drawer.getByRole('checkbox', { name: /Commission-free only/i }).check();
    await drawer.getByLabel('Energy class (HWB)').selectOption('B');
    await drawer.getByRole('button', { name: 'Apply filters' }).click();
    await expect(page).toHaveURL(/commission_free=true&min_energy_class=B/);
    const cards = page.locator('.listing-card');
    await expect(cards).toHaveCount(2);
    await expect(cards.first()).toContainText('HWB A++');
    await expect(cards.first()).toContainText('Provisionsfrei');
    await cards.first().getByRole('link').first().click();
    await expect(page.getByRole('list', { name: 'Key facts' })).toContainText('HWB A++');
    await page.getByRole('button', { name: 'Back to dashboard' }).click();
    await page.getByRole('link', { name: 'Map', exact: true }).click();
    await expect(page).toHaveURL(/commission_free=true&min_energy_class=B/);
    await page.getByTestId('filters-btn').click();
    const popover = page.getByRole('dialog', { name: 'Filters' });
    await expect(popover.getByRole('checkbox', { name: /Commission-free only/i })).toBeChecked();
    await popover.getByLabel('Energy class (HWB)').selectOption('A+');
    await popover.getByRole('button', { name: 'Apply filters' }).click();
    await expect(page).toHaveURL(/min_energy_class=A%2B(&|$)/);
    await expect(page.getByTestId('slim-listing-card')).toHaveCount(1);
    await expect(page.getByTestId('slim-listing-card')).toContainText('excellent');

    await page.setViewportSize({ width: 375, height: 812 });
    await page.goto('/dashboard?' + query + '&profile=owner_occupier');
    await page.getByRole('button', { name: 'Open filters' }).click();
    await drawer.getByLabel('Energy class (HWB)').selectOption('');
    await drawer.getByRole('button', { name: 'Apply filters' }).click();
    await expect(page).toHaveURL(/commission_free=true/);
    await expect(page).not.toHaveURL(/min_energy_class/);
    await expect(cards).toHaveCount(3);
    await page.getByRole('button', { name: 'Open filters' }).click();
    await drawer.getByRole('button', { name: 'Reset' }).click();
    await expect(drawer.getByRole('checkbox', { name: /Commission-free only/i })).not.toBeChecked();
    await expect(drawer.getByLabel('Energy class (HWB)')).toHaveValue('');
  } finally {
    await homes.deleteMany({ run });
    await db.close();
  }
});

proTest('choose websites before grouping reposts on the list, map and insights', async ({ request, baseURL, page }) => {
  test.skip(!baseURL?.includes('localhost') || !localDatabase, 'isolated database only');
  const db = await MongoClient.connect(uri);
  const homes = db.db('immo').collection('listings');
  const run = randomUUID();
  const ad = {
    run, title: run, bezirk: '1010', address: 'Schottengasse 1', rooms: 3, area_m2: 70,
    price_total: 290000, processed_at: Date.now() / 1000, score: 90, image_url: '/vienna-small.webp',
  };
  const filter = 'district=1010&max_price=299000';
  try {
    await homes.insertMany([
      { ...ad, url: run + '/1', source_enum: 'wohnnet', processed_at: ad.processed_at - 100 },
      { ...ad, url: run + '/2', source_enum: 'willhaben' },
      { ...ad, title: run + ' second', address: 'Separate street 12', url: run + '/3', source: 'findmyhome', score: 85 },
      { ...ad, title: run + ' Baurechtswohnung', address: 'Another street 11', url: run + '/4', source_enum: 'wohnnet' },
    ]);
    const query = filter + '&sources=wohnnet,findmyhome';
    const list = await (await request.get('/api/listings/top?' + query + '&limit=1')).json();
    expect(list).toMatchObject({ inventoryTotal: 2, nextOffset: 1, listings: [{ source_enum: 'wohnnet' }] });
    const map = await (await request.get('/api/listings/map?' + query)).json();
    expect(map.listings.map((item: { source_enum: string }) => item.source_enum)).toEqual(expect.arrayContaining(['wohnnet', 'findmyhome']));
    expect(map.listings).toHaveLength(2);
    expect(await (await request.get('/api/insights?' + filter + '&sources=wohnnet')).json()).toMatchObject({ total: 1 });

    const leasehold = await request.get('/api/listings/top?' + filter + '&sources=wohnnet&include_leasehold=true');
    expect(await leasehold.json()).toMatchObject({ inventoryTotal: 2 });

    await page.goto('/dashboard?' + filter);
    await page.getByRole('button', { name: 'Open filters' }).click();
    const sites = page.getByRole('group', { name: 'Listing websites' });
    await expect(sites.getByRole('checkbox')).toHaveCount(8);
    await sites.getByLabel('wohnnet').check();
    await sites.getByLabel('FindMyHome').check();
    await page.getByRole('button', { name: 'Apply filters' }).click();
    await expect(page).toHaveURL(/sources=wohnnet%2Cfindmyhome/);
    await expect(page.locator('.listing-card')).toHaveCount(2);
    await expect(page.locator('.listing-card').filter({ hasText: 'wohnnet' })).toHaveCount(1);
    await expect(page.locator('.listing-card').filter({ hasText: 'FindMyHome' })).toHaveCount(1);
    await page.getByRole('link', { name: 'Map', exact: true }).click();
    await page.getByTestId('filters-btn').click();
    await expect(sites.getByLabel('wohnnet')).toBeChecked();
    await sites.getByLabel('FindMyHome').uncheck();
    await page.getByRole('button', { name: 'Apply filters' }).click();
    await expect(page.getByTestId('slim-listing-card')).toHaveCount(1);
    await expect(page.getByTestId('slim-listing-card')).toContainText('wohnnet');
    await page.setViewportSize({ width: 375, height: 812 });
    await page.goto('/dashboard?' + query);
    await page.getByRole('button', { name: 'Open filters' }).click();
    await sites.getByRole('button', { name: 'All websites' }).click();
    await page.getByRole('button', { name: 'Apply filters' }).click();
    await expect(page).toHaveURL(new RegExp(filter + '$'));
  } finally {
    await homes.deleteMany({ run });
    await db.close();
  }
});
