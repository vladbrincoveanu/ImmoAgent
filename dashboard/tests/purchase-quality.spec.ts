import { expect, test } from '@playwright/test';
import { MongoClient } from 'mongodb';
import { createHash, randomBytes } from 'node:crypto';
import { currentListingById, purchaseStages } from '../lib/purchase-quality';
import { listingAssessment, publishRankings, rankedPurchases } from '../lib/ranked-purchases';
import { proTest } from './pro-fixture';

test('a lift edit keeps the ranked home visible unless the buyer terms also change', async ({ baseURL }) => {
  test.skip(!baseURL?.includes('localhost'), 'isolated database only');
  const client = await MongoClient.connect(process.env.MONGODB_URI || 'mongodb://127.0.0.1:27017/immo');
  const db = client.db('lift_test_' + randomBytes(8).toString('hex'));
  const prepared = process.env.PREPARED_PURCHASES;
  try {
    process.env.PREPARED_PURCHASES = '1';
    const homes = db.collection('listings');
    const flat = { title: 'Helle Wohnung', unit_number: '57', address: 'Gudrunstraße 120, 1100 Wien', bezirk: '1100',
      price_total: 254200, area_m2: 45.31, rooms: 2, image_url: '/vienna-small.webp', url_is_valid: true,
      processed_at: Math.floor(Date.now() / 1000) };
    const { insertedIds } = await homes.insertMany([
      { ...flat, url: 'https://fixture.invalid/a', source_enum: 'willhaben', lift_present: true },
      { ...flat, url: 'https://fixture.invalid/b', source_enum: 'findmyhome' },
      { ...flat, url: 'https://fixture.invalid/c', source_enum: 'immo_sn' },
    ]);
    await publishRankings(db);
    const search = async (filters: string) => (await rankedPurchases(db, new URLSearchParams('district=1100&' + filters))).homes;
    expect(await search('lift=true&sources=willhaben')).toHaveLength(1);
    const copy = { _id: insertedIds[1] };
    const checkLift = async (description: string, lift: true | null, title = flat.title) => {
      await homes.updateOne(copy, { $set: { description, title } });
      expect(await search('')).toHaveLength(1);
      expect(await search('sources=willhaben')).toMatchObject([{ lift_present: lift }]);
      expect(await search('lift=true')).toHaveLength(lift ? 1 : 0);
      expect(await search('lift=true&sources=willhaben')).toHaveLength(lift ? 1 : 0);
      for (const id of Object.values(insertedIds)) {
        const current = await currentListingById(db, id);
        expect((await listingAssessment(db, current!)).row.lift_present).toBe(lift);
      }
    };
    await checkLift('Aufzug vorhanden: nein', null);
    await checkLift('Lift ist geplant.', null);
    await checkLift('Das Haus verfügt über keinen Aufzug.', null);
    await homes.updateOne(copy, { $set: { purchase_description: 'Lift vorhanden.' } });
    expect(await search('lift=true&sources=willhaben')).toHaveLength(1);
    await homes.updateOne(copy, { $set: { purchase_description: 'Unbefristet vermietet. Kein Aufzug vorhanden.' } });
    expect(await search('sources=willhaben')).toEqual([]);

    await homes.updateOne(copy, { $unset: { purchase_description: '' }, $set: { description: 'Helle Wohnung.' } });
    await publishRankings(db);
    await checkLift('Helle Wohnung ohne Aufzug.', null);
    await checkLift('Helle Wohnung mit Aufzug.', true);
    await checkLift('Helle Wohnung – ohne Aufzug.', null);
    await checkLift('Helle Wohnung – mit Aufzug.', true);
    await checkLift('Helle Wohnung: ohne Aufzug.', null);
    await checkLift('Helle Wohnung: mit Aufzug.', true);
    await checkLift('Helle Wohnung.', null, 'Helle Wohnung: ohne Aufzug');
    await checkLift('Helle Wohnung.', null, 'Helle Wohnung: ohne Aufzug!');
    await checkLift('Helle Wohnung. Ohne Aufzug.', null, 'Helle Wohnung: ohne Aufzug!');
    await checkLift('Helle Wohnung.', null, 'Helle Wohnung ohne Aufzug');
    await checkLift('Helle Wohnung.', true, 'Helle Wohnung – mit Aufzug');
    // A reservation still warns the buyer. Only a withdrawn ad stops contributing.
    await homes.updateOne(copy, { $set: { title: 'Reserviert – Helle Wohnung ohne Aufzug' } });
    expect(await search('sources=willhaben')).toEqual([]);
    await homes.updateOne(copy, { $set: { title: 'Helle Wohnung – ohne Aufzug, unbefristet vermietet' } });
    expect(await search('sources=willhaben')).toEqual([]);
    await homes.updateOne(copy, { $set: { title: flat.title } });
    for (const description of ['Helle Wohnung: ohne Aufzug, unbefristet vermietet.',
      'Helle Wohnung: mit Aufzug. Neuer Kaufpreis € 324.000.', 'Helle Wohnung ohne Aufzug und unbefristet vermietet.',
      'Helle Wohnung ohne Aufzug. Neuer Kaufpreis € 324.000.']) {
      await homes.updateOne(copy, { $set: { description } });
      expect(await search('sources=willhaben&max_price=290000')).toEqual([]);
    }
    await homes.updateOne(copy, { $set: { description: 'Helle Wohnung.', purchase_description: 'Kein Aufzug vorhanden.' } });
    expect(await search('sources=willhaben')).toHaveLength(1);
    expect(await search('lift=true')).toEqual([]);

    const price = 'Verpflichtend Stellplatz € 25.800. Gesamtkaufpreis: € 280.000.';
    const costs = 'WE-Rücklage: € 15,00 p.M.\n' + price;
    await homes.updateOne(copy, { $unset: { purchase_description: '' }, $set: { description: 'Helle Wohnung mit Balkon.\n' + costs } });
    await publishRankings(db);
    await checkLift('Helle Wohnung ohne Aufzug und mit Balkon.\n' + costs, null);
    await checkLift('Helle Wohnung ohne Aufzug, mit Balkon.\n' + costs, null);
    await checkLift('Helle Wohnung, ohne Aufzug, mit Balkon.\n' + costs, null);
    expect((await search('sources=findmyhome'))[0].package_eur).toBe(280000);
    await homes.updateOne(copy, { $set: { description: 'Helle Wohnung ohne Aufzug und mit Balkon.\n' + costs.replace('15,00', '25,00') } });
    expect(await search('sources=willhaben')).toEqual([]);

    const description = 'Helle Wohnung.\n' + price;
    await homes.updateOne(copy, { $unset: { purchase_description: '' }, $set: { description } });
    await publishRankings(db);
    await homes.updateOne(copy, { $set: { description: 'Helle Wohnung.\nKein Aufzug vorhanden.\n' + price } });
    expect(await search('sources=willhaben')).toHaveLength(1);
    expect((await currentListingById(db, copy._id))?.package_eur).toBe(280000);
    // The preferred description now masks the parking terms. The old budget is no longer safe.
    await homes.updateOne(copy, { $set: { description, purchase_description: 'Kein Aufzug vorhanden.' } });
    expect((await currentListingById(db, copy._id))?.package_eur).toBe(flat.price_total);
    expect(await search('sources=willhaben')).toEqual([]);

    // Interruption of the parking clause makes the price unclear, even if the only new line describes the lift.
    await homes.updateOne(copy, { $unset: { purchase_description: '' }, $set: { description: 'Verpflichtend\nStellplatz € 25.800.' } });
    await publishRankings(db);
    expect((await search('sources=findmyhome'))[0].package_eur).toBe(280000);
    await homes.updateOne(copy, { $set: { description: 'Verpflichtend\nKein Aufzug vorhanden.\nStellplatz € 25.800.' } });
    expect((await currentListingById(db, copy._id))?.parking_treatment).toBe('unclear');
    expect(await search('sources=findmyhome')).toEqual([]);

    // Removing the interruption turns the owner price into an ambiguous range.
    const owner = 'Anlegerpreis: € 254.200.\nEigennutzerpreis: € 280.000 –\n';
    await homes.updateOne(copy, { $set: { title: 'Anlegerwohnung', unit_number: '58',
      address: 'Gudrunstraße 122, 1100 Wien', description: owner + 'Kein Aufzug vorhanden.\n€ 320.000' } });
    await publishRankings(db);
    const budget = 'sources=findmyhome&max_price=290000';
    expect((await search(budget))[0].price_total).toBe(280000);
    await homes.updateOne(copy, { $set: { description: owner + '€ 320.000' } });
    expect(await search(budget)).toEqual([]);
  } finally {
    if (prepared === undefined) delete process.env.PREPARED_PURCHASES;
    else process.env.PREPARED_PURCHASES = prepared;
    await db.dropDatabase();
    await client.close();
  }
});

test('citywide purchase deduplication fits in memory without disk spill', async ({ baseURL }) => {
  test.skip(!baseURL?.includes('localhost'), 'isolated database only');
  const client = await MongoClient.connect(process.env.MONGODB_URI || 'mongodb://127.0.0.1:27017/immo');
  const homes = client.db('immo').collection('listings');
  const run = randomBytes(10).toString('hex');
  try {
    const rows = Array.from({ length: 110 }, (_, i) => ({
      testRun: run, url: `https://fixture.invalid/${run}/${i}`, title: `Flat ${i}`, bezirk: '1100',
      price_total: 300000, area_m2: 75, rooms: 3, processed_at: new Date(),
    }));
    await homes.insertMany(rows);
    // Exceed the 100 MiB group limit without storing large documents in the test database.
    const result = await homes.aggregate([
      { $match: { testRun: run } },
      { $set: { description: { $concat: ['$title', 'x'.repeat(1024 * 1024)] } } },
      ...purchaseStages({}),
      { $count: 'total' },
    ], { allowDiskUse: false }).next();
    expect(result?.total).toBe(rows.length);
  } finally {
    await homes.deleteMany({ testRun: run });
    await client.close();
  }
});

proTest('purchase surfaces use fresh, distinct, non-auction homes and sourced walks', async ({ request, baseURL, page }) => {
  test.skip(!baseURL?.includes('localhost'), 'isolated database only');
  const client = await MongoClient.connect(process.env.MONGODB_URI || 'mongodb://127.0.0.1:27017/immo');
  const homes = client.db('immo').collection('listings');
  const seats = client.db('immo').collection('mcp_seats');
  const run = randomBytes(10).toString('hex');
  const key = 'immo_mcp_' + randomBytes(32).toString('base64url');
  const now = Math.floor(Date.now() / 1000);
  const row = (suffix: string, extra = {}) => ({
    testRun: run, url: 'https://fixture.invalid/' + run + '/' + suffix, title: 'Family flat ' + run,
    bezirk: '1010', price_total: 300000, area_m2: 73, rooms: 3, processed_at: now,
    image_url: '/vienna-small.webp', ubahn_walk_minutes: 5, score: 70,
    coordinates: { lat: 48.21, lon: 16.37 }, coordinate_source: 'exact', coordinate_precision_m: 10, ...extra,
  });
  const call = async (name: string, args: object) => {
    const res = await request.post('/api/mcp', { headers: {
      Authorization: 'Bearer ' + key, Accept: 'application/json, text/event-stream',
    }, data: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } } });
    expect(res.status()).toBe(200);
    const raw = await res.text();
    return JSON.parse(raw.split('\n').find(l => l.startsWith('data:'))?.slice(5) ?? raw).result.structuredContent;
  };
  try {
    await seats.insertOne({ reservation: run, state: 'active', paid_until: new Date(Date.now() + 60000),
      key_hash: createHash('sha256').update(key).digest('hex') });
    const { insertedIds: ids } = await homes.insertMany([
      row('original', { processed_at: now - 60, score: 99, energy_class: 'A', is_provisionsfrei: true }),
      row('repost', { first_scraped_at: now - 18 * 86400, price_history: [{ price_total: 350000 }] }),
      row('different', { energy_class: 'B', hwb_value: 55, maklerprovision_pct: 0, year_built: 2020, rooms: 4, area_m2: 80, address: '1010 Wien, Schottengasse 1/5', price_total: 320000, ubahn_walk_minutes: 4, ubahn_walk_source: 'listing' }),
      row('auction', { url: 'https://www.dibeo.at/expose/123zwangsversteigerung/' + run, price_total: 185000 }),
      row('bid', { title: 'Zwangsversteigerung Wohnung', price_total: 110000 }),
      row('stale', { processed_at: now - 25 * 86400, price_total: 165000 }),
      row('removed', { listing_status: 'taken', taken_at: new Date(), price_total: 180000 }),
      row('removed-auction', { listing_status: 'taken', taken_at: new Date(), title: 'Versteigerung in Wien' }),
      row('estimate', { purchase_description: 'Schätzwert: 343.000 EUR Geringstes Gebot: 171.500 EUR', price_total: 170000 }),
      row('reserved', { title: 'RESERVIERT - Altbau in Wien', price_total: 200000 }),
      row('sold', { title: 'VERKAUFT! - Objektnr. 5711262', price_total: 200000 }),
    ]);
    const filter = { districts: ['1010'], max_price_eur: 400000 };
    const pins = await call('search_listings', filter);
    expect(pins).toMatchObject({ verified_entrances: 1, matched_listings: 2 });
    expect(pins.listings[0]).toMatchObject({ precision: 'entrance', coordinates: { lat: 48.21225, lon: 16.363872 } });
    expect(pins.listings[0].transit).toMatchObject({
      origin: 'exact', metro: { name: 'Schottentor' }, tram: { distance_m: expect.any(Number) }, bus: { distance_m: expect.any(Number) },
    });
    expect(pins.listings[0].neighbourhood.daily_life).toContain('U-Bahn');
    expect(pins.listings[1].neighbourhood).toBeNull();
    expect(pins.listings[1].transit).toBeNull();
    expect(pins.listings[0].listing).toContain(String(ids[2]));
    expect(pins.listings[1]).toMatchObject({ precision: 'district', coordinates: null });
    expect(JSON.stringify(pins)).not.toMatch(/Schottengasse|Family flat|fixture.invalid/);
    const requirements = { ...filter, commission_free: true, min_energy_class: 'B' };
    const disclosed = await call('search_listings', requirements);
    expect(disclosed.listings).toEqual([pins.listings[0]]);
    expect(disclosed.listings[0]).toMatchObject({ commission_free: true, hwb_grade: 'B' });
    expect((await call('search_listings', { ...requirements, min_energy_class: 'A' })).listings).toEqual([]);
    expect((await call('compare_districts', requirements)).listings).toBe(1);
    expect((await call('price_cuts', requirements)).reduced_listings).toBe(0);
    const verified = await call('search_listings', { ...filter, verified_only: true });
    expect(verified.listings).toEqual([pins.listings[0]]);
    const hidden = await call('search_listings', { listing_id: String(ids[6]) });
    expect(hidden.listings).toEqual([]);
    // Looking up a superseded copy must not undo the newest-observation rule.
    expect((await call('search_listings', { listing_id: String(ids[0]) })).listings).toEqual([]);
    const unverified = await call('search_listings', { listing_id: String(ids[1]), verified_only: true });
    expect(unverified.listings).toEqual([]);
    const finance = { ...filter, financing: { ltv_pct: 100, fees_pct: 11, max_cash_eur: 33000, annual_rate_pct: 0 } };
    const funded = await call('search_listings', finance);
    expect(funded.listings).toHaveLength(1);
    expect(funded.listings[0].financing).toMatchObject({
      loan_eur: 300000, down_payment_eur: 0, cash_needed_eur: 33000, estimated_fees_eur: 33000,
      monthly_payment_eur: 833.33,
    });
    const link = new URL(funded.listings[0].listing);
    expect(link.search).toBe('?ltv=100&fees_pct=11&rate=0');
    await page.goto(link.pathname + link.search);
    await expect(page.getByTestId('financing-estimate')).toContainText('Cash needed€33,000');
    await expect(page.getByRole('link', { name: 'Back to Dashboard' })).toHaveAttribute('href', '/dashboard' + link.search);
    const comparison = await call('compare_districts', finance);
    expect(comparison.districts[0].cash_needed_eur.median).toBe(33000);
    expect(comparison.districts[0].estimated_equity_eur.median).toBe(0);
    for (const endpoint of ['top', 'map']) {
      const url = '/api/listings/' + endpoint + '?district=1010&sort=price_desc&limit=1&max_equity=33000';
      const atLimit = await (await request.get(url + '&ltv=100&fees_pct=11')).json();
      expect(atLimit.listings.map((l: { _id: string }) => l._id)).toEqual([String(ids[1])]);
      expect((await (await request.get(url + '&ltv=90')).json()).listings).toHaveLength(0);
      expect((await (await request.get(url + '&ltv=100&fees_pct=10')).json()).listings[0].price_total).toBe(320000);
    }
    const market = await call('compare_districts', filter);
    expect(market.listings).toBe(2);
    expect(market.districts[0].asking_eur.median).toBe(310000);
    expect(market.districts[0].ubahn_walk_minutes).toMatchObject({ n: 1, median: 4 });
    expect((await call('compare_districts', { ...filter, max_ubahn_walk_minutes: 5 })).listings).toBe(1);
    const cuts = await call('price_cuts', filter);
    expect(cuts.reduced_listings).toBe(1);
    expect(cuts.largest_reductions[0].transit).toBeNull();
    expect((await call('district_history', { district: '1010' })).months.at(-1).taken).toBe(1);
    for (const endpoint of ['top', 'map']) {
      const result = await (await request.get('/api/listings/' + endpoint + '?district=1010&max_price=400000&limit=2')).json();
      expect(result.listings.find((l: { _id: string }) => l._id === String(ids[2]))).toMatchObject({
        coordinates: pins.listings[0].coordinates, coordinate_source: 'exact',
      });
      expect(result.listings.find((l: { _id: string }) => l._id === String(ids[1])).coordinate_source).toBe('district');
      expect(result.listings.map((l: { _id: string }) => l._id).sort()).toEqual([String(ids[1]), String(ids[2])].sort());
      expect(result.listings.find((l: { _id: string }) => l._id === String(ids[1])).ubahn_walk_minutes).toBeNull();
    }
    for (const id of [ids[0], ids[1]]) {
      const result = await (await request.get('/api/listings/' + id + '/comparables')).json();
      expect(result.comparables.find((l: { _id: string }) => l._id === String(ids[2])).transit).toEqual(pins.listings[0].transit);
      expect(result.comparables.map((l: { _id: string }) => l._id)).not.toContain(String(ids[0]));
      expect(result.comparables.map((l: { _id: string }) => l._id)).not.toContain(String(ids[1]));
    }
    // A citywide search must keep the original district benchmark even
    // when the buyer's four criteria remove the other homes in that district.
    const search = '/api/listings/top?max_price=500000&min_rooms=3&min_area=70&min_year=2005';
    const citywide = await (await request.get(search)).json();
    const reference = await (await request.get('/api/listings/map?district=1010')).json();
    const byId = (id: string) => (listing: { _id: string }) => listing._id === id;
    const benchmark = reference.listings.find(byId(String(ids[2]))).price_vs_avg_pct;
    expect(benchmark).toBeNull();
    expect(citywide.listings.find(byId(String(ids[2]))).price_vs_avg_pct).toBe(benchmark);
    expect(citywide.listings.find(byId(String(ids[1])))).toBeUndefined();

    const choices = { ...filter, min_year_built: 2000, min_rooms: 3.5, min_area_m2: 76 };
    expect((await call('compare_districts', choices)).listings).toBe(1);
    for (const endpoint of ['top', 'map']) {
      const path = '/api/listings/' + endpoint + '?district=1010&limit=1&sort=price_asc&';
      for (const query of ['min_rooms=3.5', 'min_area=76', 'min_year=2000']) {
        const result = await (await request.get(path + query)).json();
        expect(result.listings.map((row: { _id: string }) => row._id)).toEqual([String(ids[2])]);
      }
    }
    const pageUrl = '/api/listings/top?district=1010&max_price=400000&limit=1&sort=price_asc';
    const first = await (await request.get(pageUrl)).json();
    expect(first).toMatchObject({ inventoryTotal: 2, nextOffset: 1, listings: [{ _id: String(ids[1]) }] });
    const last = await (await request.get(pageUrl + '&offset=' + first.nextOffset)).json();
    expect(last).toMatchObject({ inventoryTotal: 2, nextOffset: null, listings: [{ _id: String(ids[2]) }] });
    const detail = await (await request.get('/api/listings/' + ids[1])).json();
    expect(detail).toMatchObject({ coordinate_source: 'district', coordinate_precision_m: null, coordinate_precision_basis: null,
      first_scraped_at: now - 18 * 86400, ubahn_walk_minutes: null });
    const entrance = await (await request.get('/api/listings/' + ids[2])).json();
    expect(entrance).toMatchObject({ coordinate_source: 'exact', coordinate_precision_m: 10, coordinate_precision_basis: 'source_estimate' });
    for (const id of [ids[3], ids[5], ids[6]]) {
      expect((await request.get('/api/listings/' + id)).status()).toBe(404);
      const html = await (await request.get('/dashboard/listings/' + id)).text();
      expect(html).toContain('Ad taken down or no longer available');
      expect(html).not.toContain('Back to your search');
      expect(html).not.toContain('/dashboard/listings/' + id + '?');
    }
    const taken = await (await request.get('/dashboard/listings/' + ids[6] + '?max_price=390000&min_rooms=2&ltv=90&max_ltv=80&max_equity=90000')).text();
    expect(taken).toContain('href="/dashboard?max_price=390000&amp;min_rooms=2&amp;max_equity=90000&amp;ltv=80">Back to your search');
    const insight = await (await request.get('/api/insights?district=1010&max_price=400000')).json();
    expect(insight).toMatchObject({ total: 2, avg_price: 310000, good_transit_count: 0, reported_walk_count: 1 });
    const filtered = await (await request.get('/api/insights?district=1010&max_price=400000&min_year=2000&min_area=76&min_rooms=3.5')).json();
    expect(filtered).toMatchObject({ total: 1, avg_price: 320000 });
    const unknown = await (await request.get('/api/insights?district=1010&max_price=305000')).json();
    expect(unknown).toMatchObject({ total: 1, good_transit_count: null, reported_walk_count: 0 });
    const sitemap = await (await request.get('/sitemap-purchases.xml')).text();
    expect(sitemap).toContain('<loc>https://immo-wien.xyz/dashboard</loc>');
    for (const i of [0, 3, 4, 5, 6, 7]) expect(sitemap).not.toContain(String(ids[i]));
    const building = { address: 'Street ' + run, unit_number: '7', floor: 3 };
    await homes.insertMany([
      row('old-price', { ...building, processed_at: new Date((now - 3600) * 1000), price_total: 290000 }),
      row('new-price', { ...building, price_total: 390000 }),
      row('other-unit', { ...building, unit_number: '8', price_total: 390000 }),
    ]);
    expect((await call('compare_districts', filter)).listings).toBe(4);
    expect((await call('compare_districts', { ...filter, max_price_eur: 295000 })).listings).toBe(0);

    const publisher = { coordinate_source: 'publisher', coordinates: { lat: 48.21212, lon: 16.36333 } };
    const { insertedId } = await homes.insertOne(row('publisher', {
      ...publisher, address: 'Schottengasse', price_total: 250000, area_m2: 53,
    }));
    for (const endpoint of ['top', 'map']) {
      const result = await (await request.get('/api/listings/' + endpoint + '?district=1010&max_price=260000')).json();
      expect(result.listings).toMatchObject([{ ...publisher, _id: String(insertedId) }]);
    }
    expect(await (await request.get('/api/listings/' + insertedId)).json()).toMatchObject({
      ...publisher, coordinate_precision_m: null, coordinate_precision_basis: null,
    });
    const single = { listing_id: String(insertedId) };
    expect((await call('search_listings', single)).listings).toMatchObject([{ precision: 'publisher', coordinates: null }]);
    expect((await call('search_listings', { ...single, verified_only: true })).listings).toEqual([]);
  } finally {
    await homes.deleteMany({ testRun: run });
    await seats.deleteOne({ reservation: run });
    await client.close();
  }
});

test('an attic, a flat to renovate and an unbuilt flat make no bargain claim', async ({ page, baseURL }) => {
  test.skip(!baseURL?.includes('localhost'), 'isolated database only');
  const client = await MongoClient.connect(process.env.MONGODB_URI || 'mongodb://127.0.0.1:27017/immo');
  const homes = client.db('immo').collection('listings');
  const run = randomBytes(10).toString('hex');
  const flat = (i: number, extra = {}) => ({ testRun: run, url: `https://fixture.invalid/${run}/${i}`, title: `Flat ${run} ${i}`,
    property_id: run + i, bezirk: '1170', price_total: 300000, area_m2: 60, rooms: 3, processed_at: Math.floor(Date.now() / 1000),
    image_url: '/vienna-small.webp', ...extra });
  const year = new Date().getUTCFullYear() + 2;
  try {
    const { insertedIds } = await homes.insertMany([
      flat(0, { title: 'Baugenehmigter Rohdachboden ' + run, price_total: 240000, rooms: null }),
      flat(1, { purchase_description: 'Die Wohnung ist sanierungsbedürftig.', price_total: 240000 }),
      flat(2, { year_built: year, price_total: 240000 }),
      flat(3, { price_total: 240000 }),
      ...Array.from({ length: 10 }, (_, i) => flat(i + 4)),
    ]);
    const offer = page.getByRole('region', { name: 'Before you make an offer' });
    for (const [i, text] of ['Attic to convert', 'Needs renovation, so not compared with the district median', 'Planned handover · ' + year].entries()) {
      await page.goto('/dashboard/listings/' + insertedIds[i]);
      await expect(offer).toContainText(text);
      await expect(offer).not.toContainText('below district median');
    }
    await page.goto('/dashboard/listings/' + insertedIds[3]);
    await expect(offer).toContainText('20% below district median');
  } finally {
    await homes.deleteMany({ testRun: run });
    await client.close();
  }
});

test('a sale by offers shows a guide price, and stated costs replace estimates on the page', async ({ page, baseURL }) => {
  test.skip(!baseURL?.includes('localhost'), 'isolated database only');
  const client = await MongoClient.connect(process.env.MONGODB_URI || 'mongodb://127.0.0.1:27017/immo');
  const homes = client.db('immo').collection('listings');
  const run = randomBytes(10).toString('hex');
  const flat = (i: number, extra = {}) => ({ testRun: run, url: `https://fixture.invalid/${run}/${i}`, title: `Flat ${run} ${i}`,
    property_id: run + i, bezirk: '1180', price_total: 300000, area_m2: 60, rooms: 3, processed_at: Math.floor(Date.now() / 1000),
    image_url: '/vienna-small.webp', betriebskosten: 309, betriebskosten_estimated: true, ...extra });
  try {
    const { insertedIds } = await homes.insertMany([
      flat(0, { price_total: 200000, purchase_description: 'Der Verkauf wird über das digitale Angebotsverfahren abgewickelt.' }),
      flat(1, { purchase_description: '- Provisionsfrei - direkt vom Bauträger - Betriebskosten: EUR 159,92 monatlich (inkl. Rücklage EUR 53,01)' }),
      flat(2, { betriebskosten: 125.13, betriebskosten_estimated: false, purchase_description: 'Betriebskosten: € 137,64 inkl. 10% USt. WE-Rücklage: € 15,00 p.M.' }),
      ...Array.from({ length: 10 }, (_, i) => flat(i + 3)),
    ]);
    const overview = page.getByRole('region', { name: 'Listing overview' });
    const offer = page.getByRole('region', { name: 'Before you make an offer' });
    const costs = page.getByTestId('financing-estimate');
    await page.goto('/dashboard/listings/' + insertedIds[0]);
    await expect(overview).toContainText('Guide price€200,000');
    await expect(offer).toContainText('Buyers make offers, so the final price can be higher or lower.');
    await expect(offer).not.toContainText('below district median');
    // €2.50 and €1.20 per m², not the stored estimate that already contains a reserve.
    await expect(costs).toContainText('Est. running costs€150');
    await expect(costs).toContainText('Est. reserve€72');
    await page.goto('/dashboard/listings/' + insertedIds[1]);
    await expect(overview).toContainText('Asking price€300,000');
    await expect(overview).toContainText('Provisionsfrei');
    await expect(costs).toContainText('Monthly bill incl. reserve€160');
    await expect(costs).not.toContainText('Est. reserve');
    await expect(costs).toContainText('no agent fee');
    await page.goto('/dashboard/listings/' + insertedIds[2]);
    await expect(costs).toContainText('Running costs€138');
    await expect(costs).toContainText('Reserve€15');
    await expect(costs).not.toContainText('Est.');
  } finally {
    await homes.deleteMany({ testRun: run });
    await client.close();
  }
});

test('a building loan, an unapproved studio and a tied sale are visible before a buyer trusts the price', async ({ page, request, baseURL }) => {
  test.skip(!baseURL?.includes('localhost'), 'isolated database only');
  const client = await MongoClient.connect(process.env.MONGODB_URI || 'mongodb://127.0.0.1:27017/immo');
  const homes = client.db('immo').collection('listings');
  const run = randomBytes(10).toString('hex');
  const flat = (i: number, extra = {}) => ({ testRun: run, url: `https://fixture.invalid/${run}/${i}`, title: `Flat ${run} ${i}`,
    property_id: run + i, bezirk: '1160', price_total: 300000, area_m2: 60, rooms: 3, processed_at: Math.floor(Date.now() / 1000),
    image_url: '/vienna-small.webp', ...extra });
  try {
    const { insertedIds } = await homes.insertMany([
      flat(0, { price_total: 240000, purchase_description: 'Betriebskosten betragen ca. EUR 264 (inkl. Rücklage). Anteilige Sanierung: Darlehensraten (monatlich 942 €).' }),
      flat(1, { price_total: 240000, purchase_description: 'Diese als Atelier gewidmete Liegenschaft ist hell.' }),
      flat(2, { price_total: 240000, purchase_description: 'Verkauf ausschließlich gemeinsam mit einer der großen Penthousewohnungen.' }),
      flat(3, { price_total: 240000, purchase_description: 'Ein Stellplatz kann in der Tiefgarage um € 44.000,- erworben werden.' }),
      flat(4, { price_total: 240000, purchase_description: 'Garagenplatz muss für 20.000€ dazu gekauft werden.' }),
      flat(5, { price_total: 240000, purchase_description: 'Gesamt: EUR 264,00 bestehend aus: Betriebskosten: EUR 150,00 Rücklage: EUR 60,00 Darlehen: EUR 54,00' }),
      flat(6, { price_total: 240000, purchase_description: 'Aufgrund der Feuchtigkeit ist das Objekt nicht als klassische Wohnung für eine dauerhafte Wohnnutzung zu positionieren.' }),
      ...Array.from({ length: 10 }, (_, i) => flat(i + 7)),
    ]);
    const offer = page.getByRole('region', { name: 'Before you make an offer' });
    const costs = page.getByTestId('financing-estimate');
    await page.goto('/dashboard/listings/' + insertedIds[0]);
    await expect(costs).toContainText('Monthly bill incl. reserve€264');
    await expect(costs).toContainText('Building loan€942');
    await expect(offer).toContainText('A building renovation loan adds €942 a month.');
    await expect(offer).toContainText('Building loan not in the price, so not compared with the district median');
    // The bill contains this loan, so nothing comes on top.
    await page.goto('/dashboard/listings/' + insertedIds[5]);
    await expect(costs).toContainText('Monthly bill incl. reserve€264');
    await expect(page.locator('main')).not.toContainText('Building loan');
    for (const [i, label, warning] of [[1, 'Not approved for living', 'Ask whether you may live there.'],
      [2, 'Sold only with another home', 'You cannot buy this home alone.'],
      [6, 'Not suited to living', 'not suited to living there permanently']] as const) {
      await page.goto('/dashboard/listings/' + insertedIds[i]);
      await expect(offer).toContainText(label);
      await expect(offer).toContainText(warning);
      await expect(offer).not.toContainText('below district median');
    }
    await page.goto('/dashboard/listings/' + insertedIds[3]);
    await expect(offer).toContainText('Optional parking €44,000 is excluded.');
    // A home whose parking may be skipped stays in a search with a budget. One whose garage must be bought does not fit it.
    const found = await (await request.get('/api/listings/top?district=1160&max_price=250000&limit=50')).json();
    const ids = found.listings.map((row: { _id: string }) => row._id);
    expect(ids).toContain(String(insertedIds[3]));
    expect(ids).not.toContain(String(insertedIds[4]));
  } finally {
    await homes.deleteMany({ testRun: run });
    await client.close();
  }
});
