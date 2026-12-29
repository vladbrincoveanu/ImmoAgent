import { test, expect } from '@playwright/test';
import { MongoClient, type ObjectId } from 'mongodb';
import { randomUUID } from 'node:crypto';

const uri = process.env.MONGODB_URI || 'mongodb://127.0.0.1:27017/immo';
const localDatabase = /^mongodb:\/\/(127\.0\.0\.1|localhost)[:/]/.test(uri);

test('district figures average only sourced walks and only the trend is cached', async ({ request, baseURL }) => {
  test.skip(!baseURL?.includes('localhost') || !localDatabase, 'isolated database only');
  const db = await MongoClient.connect(uri);
  const homes = db.db('immo').collection('listings');
  const run = randomUUID();
  const now = Date.now() / 1000;
  const seed = async (district: string, rows: Record<string, unknown>[]) => (await homes.insertMany(rows.map((row, i) => ({
    run, url: `https://fixture.invalid/${run}/${district}/${i}`, title: run, property_id: run + district + i, bezirk: district,
    rooms: 3, area_m2: 80, price_total: 400000, processed_at: now, ...row,
  })))).insertedIds[0] as ObjectId;
  const walk = (minutes: unknown, source: string | null = 'listing') => ({ ubahn_walk_minutes: minutes, ubahn_walk_source: source });
  const stats = (id: ObjectId) => request.get(`/api/listings/${id}/zone-stats`);
  try {
    const mixed = await seed('1170', [
      walk(4), walk(9), walk(120),
      walk(30, 'district'), walk(30, null), walk(121), walk(0), walk('7'), walk(null), {},
      // The current ad of the first home replaces its older walk.
      { property_id: run + '11700', processed_at: now - 3600, ...walk(100) },
    ]);
    const response = await stats(mixed);
    expect(await response.json()).toMatchObject({ total_in_district: 10, matching_budget: 10, avg_ubahn_minutes: 44.3 });
    expect(response.headers()['cache-control'] ?? '').not.toContain('s-maxage');

    const none = await seed('1180', [walk(5, 'district'), walk(121), {}]);
    expect(await (await stats(none)).json()).toMatchObject({ total_in_district: 3, avg_ubahn_minutes: null });

    const trend = await request.get('/api/district-trend/1170');
    expect((await trend.json()).months).toHaveLength(1);
    expect(trend.headers()['cache-control']).toBe('public, s-maxage=300, stale-while-revalidate=86400');
    const empty = await request.get(`/api/district-trend/${run}empty`);
    expect((await empty.json()).months).toEqual([]);
    expect(empty.headers()['cache-control'] ?? '').not.toContain('s-maxage');

    await homes.updateOne({ _id: mixed }, { $set: { listing_status: 'taken' } });
    expect((await stats(mixed)).status()).toBe(404);
  } finally {
    await homes.deleteMany({ run });
    await db.close();
  }
});

test('a let, leasehold or unfinished home never counts as below the district median', async ({ request, baseURL }) => {
  test.skip(!baseURL?.includes('localhost') || !localDatabase, 'isolated database only');
  const db = await MongoClient.connect(uri);
  const homes = db.db('immo').collection('listings');
  const run = randomUUID();
  const now = Math.floor(Date.now() / 1000);
  const terms = ['Unbefristet vermietet.', 'Auf Pachtgrund.', 'Fertigstellung: Q4 2099.'];
  const flat = (i: number, row: object) => ({ run, url: `https://fixture.invalid/${run}/${i}`, title: run + i, property_id: run + i,
    bezirk: '1190', rooms: 3, area_m2: 60, price_total: 300000, image_url: '/vienna-small.webp', url_is_valid: true, processed_at: now, ...row });
  try {
    const { insertedIds } = await homes.insertMany([flat(0, { price_total: 240000 }),
      ...terms.map((purchase_description, i) => flat(i + 1, { price_total: 240000, purchase_description })),
      ...Array.from({ length: 9 }, (_, i) => flat(i + 4, {}))]);
    const [eligible, ...excluded] = [0, 1, 2, 3].map(i => String(insertedIds[i]));
    const optIn = 'district=1190&include_indefinitely_rented=true&include_leasehold=true&limit=100';
    const found = async (path: string, query = '') => (await (await request.get(
      `/api/listings/${path}?${optIn}&sort=price_asc${query}`)).json()).listings as { _id: string; price_vs_avg_pct: number | null }[];
    for (const pct of [-20, null]) {
      if (pct == null) await homes.deleteOne({ _id: insertedIds[12] });
      const detail = async (id: string) => (await request.get('/api/listings/' + id)).json();
      expect(await detail(eligible)).toMatchObject({ price_vs_avg_pct: pct, price_sample: { n: pct ? 10 : 9, median: 5000 } });
      for (const id of excluded) expect(await detail(id)).toMatchObject({ price_vs_avg_pct: null, price_sample: { median: 5000 } });
      for (const path of ['top', 'map']) {
        expect((await found(path, '&below_avg_pct=10')).map(row => row._id)).toEqual(pct ? [eligible] : []);
        const all = await found(path);
        for (const id of excluded) expect(all.find(row => row._id === id)).toMatchObject({ price_vs_avg_pct: null });
      }
    }
  } finally {
    await homes.deleteMany({ run });
    await db.close();
  }
});
