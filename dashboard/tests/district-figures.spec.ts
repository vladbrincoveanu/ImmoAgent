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
    run, url: `https://fixture.invalid/${run}/${district}/${i}`, title: run, property_id: run + district + i, bezirk: run + district,
    rooms: 3, area_m2: 80, price_total: 400000, processed_at: now, ...row,
  })))).insertedIds[0] as ObjectId;
  const walk = (minutes: unknown, source: string | null = 'listing') => ({ ubahn_walk_minutes: minutes, ubahn_walk_source: source });
  const stats = (id: ObjectId) => request.get(`/api/listings/${id}/zone-stats`);
  try {
    const mixed = await seed('mixed', [
      walk(4), walk(9), walk(120),
      walk(30, 'district'), walk(30, null), walk(121), walk(0), walk('7'), walk(null), {},
      // The current ad of the first home replaces its older walk.
      { property_id: run + 'mixed0', processed_at: now - 3600, ...walk(100) },
    ]);
    const response = await stats(mixed);
    expect(await response.json()).toMatchObject({ total_in_district: 10, matching_budget: 10, avg_ubahn_minutes: 44.3 });
    expect(response.headers()['cache-control'] ?? '').not.toContain('s-maxage');

    const none = await seed('none', [walk(5, 'district'), walk(121), {}]);
    expect(await (await stats(none)).json()).toMatchObject({ total_in_district: 3, avg_ubahn_minutes: null });

    const trend = await request.get(`/api/district-trend/${run}mixed`);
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
