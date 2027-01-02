import { afterEach, beforeEach, expect, it, jest } from '@jest/globals';
import { type Db, type Document, ObjectId } from 'mongodb';
import { revalidateTag } from 'next/cache';
import { hasLastPage, landingPage, landingTag } from './default-tab-cache';
import { invalidatePurchasePages } from './first-purchase-page';
import { landingDetails, sharedDetails } from './landing-details';

const mockCache = new Map<string, { json: string; at: number; tags: string[] }>();
// Like Next: results are stored as JSON, errors are not stored, and an old result is served while it is read again.
jest.mock('next/cache', () => ({
  revalidateTag: (tag: string) => {
    for (const [key, entry] of mockCache) if (entry.tags.includes(tag)) mockCache.delete(key);
  },
  unstable_cache: (load: () => Promise<unknown>, key: string[], { revalidate, tags }: { revalidate: number | false; tags: string[] }) => async () => {
    const fill = async () => {
      const value = await load();
      mockCache.set(key.join(), { json: JSON.stringify(value), at: Date.now(), tags });
      return value;
    };
    const entry = mockCache.get(key.join());
    if (!entry) return fill();
    if (revalidate !== false && Date.now() - entry.at > revalidate * 1000) void fill().catch(() => {});
    return JSON.parse(entry.json);
  },
}));

const minute = 60_000;
const start = Date.now();
let now = start;
const homeId = new ObjectId(), flatId = new ObjectId();
let sale: Document | null, flat: Document | null, scan: Date | null;
let broken: string[], reads: string[];

function answer(name: string, rows: Document[]) {
  reads.push(name);
  return broken.includes(name) ? Promise.reject(new Error(name + ' failed')) : Promise.resolve(rows);
}

const db = { collection: (name: string) => name === 'scan_runs'
  ? { find: () => ({ next: () => answer('scan', []).then(() => scan && { finished_at: scan }) }) }
  : { aggregate: ([{ $match }]: Document[]) => ({ toArray: () => {
    if ($match._id) return answer('check', [sale, flat].filter((row): row is Document => !!row));
    if ($match.address) return answer($match['price_history.0'] ? 'changed' : 'recent', sale ? [{ ...sale }] : []);
    return answer('co-ops', flat ? [flat] : []);
  } }) } } as unknown as Db;

const full = ['changed', 'recent', 'co-ops', 'scan'];

beforeEach(() => {
  landingPage.invalidate();
  now += 60 * minute;
  jest.spyOn(Date, 'now').mockImplementation(() => now);
  jest.spyOn(console, 'error').mockImplementation(() => {});
  sale = { _id: homeId, bezirk: '1100', address: 'Inzersdorfer Straße 60, 1100 Wien', rooms: 3, area_m2: 80,
    price_total: 390000, processed_at: start / 1000, url: 'https://www.willhaben.at/iad/immobilien/d/eigentumswohnung/x-1/',
    source_enum: 'willhaben', price_history: [{ price_total: 410000, recorded_at: new Date(start - 86400000) }],
    image_url: '/vienna-small.webp', terms: 'a' };
  flat = { _id: flatId, bezirk: '1220', price_total: 878.03, own_funds: 9569.12, rooms: 2, area_m2: 66.5, terms: 'b' };
  scan = new Date(now - 5 * minute);
  broken = [];
  reads = [];
});
afterEach(() => { jest.restoreAllMocks(); });

const visit = async () => { reads = []; return landingDetails(db); };

it('reads everything once, then only checks the homes it shows', async () => {
  const first = await visit();
  expect(first).toMatchObject({ flats: [{ id: String(flatId), rent: 878.03 }], home: { sale: { id: String(homeId), price: 390000 } } });
  expect(reads).toEqual(full);
  now += minute;
  expect(await visit()).toEqual(JSON.parse(JSON.stringify(first)));
  expect(reads).toEqual(['check']);
});

it('keeps the time of the scan, not its age', async () => {
  await visit();
  now += 4 * minute;
  expect((await visit()).updated).toBe(scan!.getTime());
  expect(reads).toEqual(['check']);
});

it('refreshes after five minutes and never serves a result older than fifteen', async () => {
  await visit();
  scan = new Date(now + minute);
  now += 6 * minute;
  await visit();
  expect(reads).toEqual(expect.arrayContaining([...full, 'check']));
  await new Promise(setImmediate); // the refresh runs in the background
  expect((await visit()).updated).toBe(scan.getTime());
  expect(reads).toEqual(['check']);

  scan = new Date(now + minute);
  now += 16 * minute;
  expect((await visit()).updated).toBe(scan.getTime());
});

it.each(full)('shows the rest when the %s query fails, and does not cache it', async name => {
  broken = [name];
  const partial = await visit();
  expect(partial.flats).toHaveLength(name === 'co-ops' ? 0 : 1);
  // Either sample alone can supply the example.
  expect(partial.home?.sale.id).toBe(String(homeId));
  expect(partial.updated).toBe(name === 'scan' ? undefined : scan!.getTime());
  broken = [];
  const next = await visit();
  expect(reads).toEqual(full);
  expect(next).toMatchObject({ flats: [{}], home: {}, updated: scan!.getTime() });
});

it('caches a database that really has nothing to show', async () => {
  sale = flat = scan = null;
  expect(await visit()).toMatchObject({ flats: [], home: undefined, updated: undefined });
  expect(await visit()).toMatchObject({ flats: [] });
  expect(reads).toEqual([]);
});

it.each<[string, () => void]>([
  ['withdrawn sale', () => { sale = null; }],
  ['let co-op flat', () => { flat = null; }],
  ['repriced sale', () => { sale = { ...sale, price_total: 380000, terms: 'c' }; }],
  ['repriced co-op flat', () => { flat = { ...flat, price_total: 878.9, terms: 'c' }; }],
])('never shows a cached %s, and replaces the cached result', async (_, change) => {
  await visit();
  now += minute;
  change();
  const page = await visit();
  expect(page.home?.sale.price).toBe(sale?.price_total);
  expect(page.flats.map(f => f.rent)).toEqual(flat ? [flat.price_total] : []);
  expect(reads).toEqual(['check', ...full]);
  now += 1000;
  await visit();
  expect(reads).toEqual(['check']);
});

it('reads live when the check fails', async () => {
  await visit();
  now += minute;
  sale = null;
  broken = ['check'];
  expect((await visit()).home).toBeUndefined();
});

it('is cleared with the purchase pages', async () => {
  await visit();
  invalidatePurchasePages();
  await visit();
  expect(reads).toEqual(full);
});

it('keeps the last shared home page if a query fails, but shows a first page without it', async () => {
  expect((await sharedDetails(db, true)).home?.sale.id).toBe(String(homeId));
  expect(mockCache.size).toBe(0);
  broken = ['co-ops'];
  await expect(sharedDetails(db, true)).rejects.toThrow();
  expect(await sharedDetails(db, false)).toMatchObject({ flats: [], home: { sale: { id: String(homeId) } } });
});

it('knows that there is no earlier home page after a start, a withdrawal or in a build', async () => {
  expect(await hasLastPage(false)).toBe(false);
  expect(await hasLastPage(false)).toBe(true);
  expect(await hasLastPage(true)).toBe(false);
  revalidateTag(landingTag);
  expect(await hasLastPage(false)).toBe(false);
  expect(await hasLastPage(false)).toBe(true);
  process.env.NEXT_PHASE = 'phase-production-build';
  try {
    expect(await hasLastPage(false)).toBe(false);
  } finally {
    delete process.env.NEXT_PHASE;
  }
});
