import { expect, test } from '@playwright/test';
import { MongoClient } from 'mongodb';
import { createHash, randomBytes } from 'node:crypto';

test('purchase surfaces use fresh, distinct, non-auction homes and sourced walks', async ({ request, baseURL }) => {
  test.skip(!baseURL?.includes('localhost'), 'isolated database only');
  const client = await MongoClient.connect('mongodb://127.0.0.1:27017/immo');
  const homes = client.db().collection('listings');
  const seats = client.db().collection('mcp_seats');
  const run = randomBytes(10).toString('hex');
  const key = 'immo_mcp_' + randomBytes(32).toString('base64url');
  const now = Math.floor(Date.now() / 1000);
  const row = (suffix: string, extra = {}) => ({
    testRun: run, url: 'https://fixture.invalid/' + run + '/' + suffix, title: 'Family flat ' + run,
    bezirk: '1010', price_total: 300000, area_m2: 73, rooms: 3, processed_at: now,
    image_url: '/vienna-small.webp', ubahn_walk_minutes: 5, score: 70, ...extra,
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
      row('original', { processed_at: now - 60, score: 99 }),
      row('repost', { first_scraped_at: now - 18 * 86400, price_history: [{ price_total: 350000 }] }),
      row('different', { year_built: 2020, rooms: 4, area_m2: 80, address: 'Other street 1', price_total: 320000, ubahn_walk_minutes: 4, ubahn_walk_source: 'listing' }),
      row('auction', { url: 'https://www.dibeo.at/expose/123zwangsversteigerung/' + run, price_total: 185000 }),
      row('bid', { title: 'Zwangsversteigerung Wohnung', price_total: 110000 }),
      row('stale', { processed_at: now - 25 * 86400, price_total: 165000 }),
      row('removed', { listing_status: 'taken', taken_at: new Date(), price_total: 180000 }),
      row('removed-auction', { listing_status: 'taken', taken_at: new Date(), title: 'Versteigerung in Wien' }),
    ]);
    const filter = { districts: ['1010'], max_price_eur: 400000 };
    const market = await call('compare_districts', filter);
    expect(market.listings).toBe(2);
    expect(market.districts[0].asking_eur.median).toBe(310000);
    expect(market.districts[0].ubahn_walk_minutes).toMatchObject({ n: 1, median: 4 });
    expect((await call('compare_districts', { ...filter, max_ubahn_walk_minutes: 5 })).listings).toBe(1);
    expect((await call('price_cuts', filter)).reduced_listings).toBe(1);
    expect((await call('district_history', { district: '1010' })).months[0].taken).toBe(1);
    for (const endpoint of ['top', 'map']) {
      const result = await (await request.get('/api/listings/' + endpoint + '?district=1010&max_price=400000&limit=2')).json();
      expect(result.listings.map((l: { _id: string }) => l._id).sort()).toEqual([String(ids[1]), String(ids[2])].sort());
      expect(result.listings.find((l: { _id: string }) => l._id === String(ids[1])).ubahn_walk_minutes).toBeNull();
    }
    for (const id of [ids[0], ids[1]]) {
      const result = await (await request.get('/api/listings/' + id + '/comparables')).json();
      expect(result.comparables.map((l: { _id: string }) => l._id)).toContain(String(ids[2]));
      expect(result.comparables.map((l: { _id: string }) => l._id)).not.toContain(String(ids[0]));
      expect(result.comparables.map((l: { _id: string }) => l._id)).not.toContain(String(ids[1]));
    }
    const choices = { ...filter, min_year_built: 2000, min_rooms: 3.5, min_area_m2: 76 };
    expect((await call('compare_districts', choices)).listings).toBe(1);
    for (const endpoint of ['top', 'map']) {
      const path = '/api/listings/' + endpoint + '?district=1010&limit=1&sort=price_asc&';
      for (const query of ['min_rooms=3.5', 'min_area=76', 'min_year=2000']) {
        const result = await (await request.get(path + query)).json();
        expect(result.listings.map((row: { _id: string }) => row._id)).toEqual([String(ids[2])]);
      }
    }
    const page = '/api/listings/top?district=1010&max_price=400000&limit=1&sort=price_asc';
    const first = await (await request.get(page)).json();
    expect(first).toMatchObject({ inventoryTotal: 2, nextOffset: 1, listings: [{ _id: String(ids[1]) }] });
    const last = await (await request.get(page + '&offset=' + first.nextOffset)).json();
    expect(last).toMatchObject({ inventoryTotal: 2, nextOffset: null, listings: [{ _id: String(ids[2]) }] });
    const detail = await (await request.get('/api/listings/' + ids[1])).json();
    expect(detail).toMatchObject({ first_scraped_at: now - 18 * 86400, ubahn_walk_minutes: null });
    for (const id of [ids[3], ids[5], ids[6]]) {
      expect((await request.get('/api/listings/' + id)).status()).toBe(404);
      const html = await (await request.get('/dashboard/listings/' + id)).text();
      expect(html).not.toContain('Family flat ' + run);
    }
    const insight = await (await request.get('/api/insights?district=1010&max_price=400000')).json();
    expect(insight).toMatchObject({ total: 2, avg_price: 310000, good_transit_count: 1, reported_walk_count: 1 });
    const filtered = await (await request.get('/api/insights?district=1010&max_price=400000&min_year=2000&min_area=76&min_rooms=3.5')).json();
    expect(filtered).toMatchObject({ total: 1, avg_price: 320000 });
    const unknown = await (await request.get('/api/insights?district=1010&max_price=305000')).json();
    expect(unknown).toMatchObject({ total: 1, good_transit_count: null, reported_walk_count: 0 });
    const sitemap = await (await request.get('/sitemap.xml')).text();
    expect(sitemap).toContain(String(ids[1]));
    for (const i of [0, 3, 4, 5, 6, 7]) expect(sitemap).not.toContain(String(ids[i]));
    const building = { address: 'Street ' + run, unit_number: '7', floor: 3 };
    await homes.insertMany([
      row('old-price', { ...building, processed_at: new Date((now - 3600) * 1000), price_total: 290000 }),
      row('new-price', { ...building, price_total: 390000 }),
      row('other-unit', { ...building, unit_number: '8', price_total: 390000 }),
    ]);
    expect((await call('compare_districts', filter)).listings).toBe(4);
    expect((await call('compare_districts', { ...filter, max_price_eur: 295000 })).listings).toBe(0);
  } finally {
    await homes.deleteMany({ testRun: run });
    await seats.deleteOne({ reservation: run });
    await client.close();
  }
});
