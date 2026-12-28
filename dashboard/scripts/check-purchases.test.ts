import { execFile } from 'node:child_process';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';

const flat = { _id: 'private-id', price_total: 390000, package_eur: 390000, rooms: 2, area_m2: 50, score: 70,
  unit_count: 2, lowest_owner_price: 380000, ubahn_walk_minutes: 5, first_scraped_at: 1, possession: 'unknown', ranking: {},
  price_history: null };
const familyFlat = { ...flat, price_total: 450000, package_eur: 450000, lowest_owner_price: 440000, rooms: 3, area_m2: 65 };

/** Runs the command against synthetic pages. `family` answers the nth family request. */
async function run(family: (load: number) => object) {
  const queries: URLSearchParams[] = [];
  let loads = 0;
  const server = createServer((req, res) => {
    const query = new URL(req.url!, 'http://localhost').searchParams;
    queries.push(query);
    res.end(JSON.stringify({ listings: [query.get('max_price') === '500000' ? family(++loads) : flat] }));
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    const { port } = server.address() as AddressInfo;
    return await new Promise<{ code: unknown; output: string; queries: URLSearchParams[] }>(resolve => {
      execFile(process.execPath, [join(__dirname, 'check-purchases.mjs'), `http://127.0.0.1:${port}`],
        (error, stdout, stderr) => resolve({ code: error ? error.code : 0, output: stdout + stderr, queries }));
    });
  } finally {
    server.close();
  }
}

test('checks both searches 50 times on plain and legacy ranking URLs', async () => {
  const { code, output, queries } = await run(() => ({ ...familyFlat, score: null, ubahn_walk_minutes: null }));
  expect({ code, output }).toMatchObject({ code: 0 });
  const family = queries.filter(q => q.get('max_price') === '500000');
  const budget = queries.filter(q => q.get('max_price') === '400000' && !q.has('sort') && !q.has('max_ubahn_walk'));
  expect(family.every(q => q.get('min_rooms') === '3' && q.get('min_area') === '65')).toBe(true);
  for (const loads of [family, budget]) {
    expect(loads).toHaveLength(50);
    expect(loads.filter(q => q.get('ranking') === 'location')).toHaveLength(25);
  }
  expect(queries).toHaveLength(102);
});

test.each([
  ['a two-room flat', () => ({ ...familyFlat, rooms: 2 }), 'load 1: listing below the room minimum'],
  ['an undersized flat', () => ({ ...familyFlat, area_m2: 64 }), 'load 1: listing below the area minimum'],
  ['a missing compared field', () => ({ ...familyFlat, unit_count: undefined }), 'load 1: listing without a compared field'],
  ['a package price change on one load', (load: number) => ({ ...familyFlat, package_eur: load === 7 ? 475000 : 450000 }),
    'load 7: order, prices, scores, groups or walks changed'],
  ['a building price change on one load', (load: number) => ({ ...familyFlat, lowest_owner_price: load === 7 ? 430000 : 440000 }),
    'load 7: order, prices, scores, groups or walks changed'],
  ['a lost original price on one load', (load: number) => ({ ...familyFlat, price_history: load === 7 ? null : [{ price_total: 470000 }] }),
    'load 7: order, prices, scores, groups or walks changed'],
])('fails the family search on %s without printing listing data', async (_, family, reason) => {
  const { code, output } = await run(family);
  expect(code).toBe(1);
  expect(output).toContain('Family search, ' + reason);
  expect(output).not.toMatch(/private-id|4[3-7][05]000/);
});
