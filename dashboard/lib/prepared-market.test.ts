import { afterEach, beforeEach, expect, it, jest } from '@jest/globals';
import { gunzipSync } from 'node:zlib';
import { ObjectId, type Db, type Document } from 'mongodb';
import { DISTRICT_CENTROIDS } from './district-centroids';
import { buildMarketReport } from './market-history';
import { purchasePricePerSqmConditions } from './purchase-listing-query';
import { areas, latestMarketReports, publishMarketReports, sizeFilter, storedMarketReport, type Size } from './prepared-market';

const now = Date.parse('2026-03-19T13:00Z');
const day = 86_400_000;
const districts = Object.keys(DISTRICT_CENTROIDS);
const scans = [{ started_at: new Date(now - 9 * day) }, { started_at: new Date(now - day) }];
let ads: Document[];
let stored: Map<string, Document>;
let parts: number[];
let onPart: (district: string) => void;
let onInsert: (docs: Document[]) => void;

// Listings answer the two pipelines of the job: the part boundaries and one part.
const listings = { aggregate: (pipeline: Document[]) => ({ async toArray() {
  // Every read keeps the limits on the price per m².
  for (const condition of purchasePricePerSqmConditions()) expect(JSON.stringify(pipeline)).toContain(JSON.stringify(condition));
  const group = pipeline.findIndex(stage => stage.$group);
  if (group > 0) {
    // MongoDB promises no order without a sort, and unordered boundaries would lose ads.
    const sorted = pipeline.slice(0, group).some(stage => stage.$sort?._id === 1);
    const inOrder = sorted ? ads : ads.toReversed();
    const [, , size] = pipeline.at(-1)!.$project.starts.$map.input.$range;
    return districts.map(_id => ({ _id, starts: inOrder.filter(ad => ad.bezirk === _id)
      .filter((_, i) => i && i % size === 0).map(ad => ad._id) }));
  }
  const bezirk = pipeline.find(stage => stage.$match?.bezirk)!.$match.bezirk;
  // As in MongoDB, an empty condition on _id matches nothing.
  const within = (ad: Document, condition: Document): boolean => condition.$and
    ? condition.$and.every((part: Document) => within(ad, part))
    : !condition._id || Object.keys(condition._id).length > 0 && Object.entries(condition._id).every(([op, id]) =>
      op === '$gte' ? String(ad._id) >= String(id) : op === '$lt' && String(ad._id) < String(id));
  onPart(bezirk);
  const rows = ads.filter(ad => ad.bezirk === bezirk && within(ad, pipeline[0].$match));
  parts.push(rows.length);
  return rows;
} }) };
const reports = {
  createIndex: jest.fn(async () => {}),
  async insertMany(docs: Document[]) { onInsert(docs); for (const doc of docs) stored.set(doc._id, doc); },
  async replaceOne({ _id }: Document, doc: Document) { stored.set(_id, doc); },
  async findOne({ _id }: Document) { return stored.get(_id) ?? null; },
};
// Any other collection, such as the saved searches behind the alerts, fails the test.
const collections: Record<string, unknown> = { listings, market_reports: reports,
  scan_runs: { find: () => ({ toArray: async () => scans }) } };
const db = { collection: (name: string) => {
  if (!collections[name]) throw new Error('Unexpected collection ' + name);
  return collections[name];
} } as unknown as Db;

async function report(district: string | null, size: Size) {
  const generation = await latestMarketReports(db);
  return JSON.parse(gunzipSync(Buffer.from(await storedMarketReport(db, generation!, district, size), 'base64')).toString());
}

beforeEach(() => {
  jest.spyOn(Date, 'now').mockReturnValue(now);
  stored = new Map();
  parts = [];
  onPart = onInsert = () => {};
  // 2,600 ads in one district need three parts. The other districts stay whole.
  // One portal's 400 first sightings on one day are catch-up, mostly outside the smaller selections.
  ads = Array.from({ length: 5000 }, (_, i) => {
    const first = i < 400 ? now - 20 * day : now - (1 + i * 7 % 300) * day;
    const gone = i % 20 < 9;
    return {
      _id: new ObjectId(Math.floor(first / 1000).toString(16) + i.toString(16).padStart(16, '0')), title: 'Flat ' + i,
      bezirk: i < 2600 ? '1220' : districts[i % 22], source_enum: i % 3 ? 'willhaben' : 'dibeo', agency_name: 'Agency ' + i % 40,
      price_total: 200_000 + i * 37, price_at_scrape: 205_000 + i * 36, area_m2: 30 + i % 90, rooms: 1 + i % 5,
      first_scraped_at: first / 1000, processed_at: (gone ? first + day / 2 : now - day) / 1000,
      ...(gone && { listing_status: 'taken', taken_at: new Date(first + day * .75), offline_reason: i % 2 ? 'sold' : 'removed' }),
    };
  }).sort((a, b) => a.bezirk.localeCompare(b.bezirk) || String(a._id).localeCompare(String(b._id)));
});
afterEach(() => { jest.restoreAllMocks(); });

it('stores the same report as a calculation over all ads for every district and size', async () => {
  expect(await publishMarketReports(db)).toEqual({ ads: 5000, reports: 96 });
  expect(Math.max(...parts)).toBe(1000);
  expect(parts).toHaveLength(25);
  for (const district of [null, ...districts]) for (const size of Object.keys(areas) as Size[]) {
    const expected = await buildMarketReport(ads, district, now, scans.map(run => run.started_at), sizeFilter(size));
    expect(await report(district, size)).toEqual(JSON.parse(JSON.stringify(expected)));
  }
  expect((await report('1220', 'small')).tracked).toBeLessThan((await report('1220', 'all')).tracked);
  expect((await report(null, 'all')).months.some((m: Document) => m.backlogIn)).toBe(true);
}, 60_000);

it.each([
  ['a part of the history cannot be read', () => { onPart = district => { if (district === '1220') throw new Error('offline'); }; }],
  ['only some reports are saved', () => { onInsert = docs => { if (docs[0]._id.includes('/1100/')) throw new Error('offline'); }; }],
  ['the history is empty', () => { ads = []; }],
])('keeps the last complete reports when %s', async (_, fail) => {
  ads = ads.slice(0, 300);
  await publishMarketReports(db);
  const [before, generation] = [await report(null, 'all'), await latestMarketReports(db)];
  jest.mocked(Date.now).mockReturnValue(now + 7 * day / 24);
  fail();
  await expect(publishMarketReports(db)).rejects.toThrow();
  expect(await latestMarketReports(db)).toBe(generation);
  expect(await report(null, 'all')).toEqual(before);
});

it('lets every report expire after a day, including those of a failed run, but never the marker', async () => {
  ads = ads.slice(0, 300);
  onInsert = docs => { if (docs[0]._id.includes('/1100/')) throw new Error('offline'); };
  await expect(publishMarketReports(db)).rejects.toThrow('offline');
  expect(await latestMarketReports(db)).toBeNull();
  expect(stored.size).toBeGreaterThan(0);
  onInsert = () => {};
  await publishMarketReports(db);
  expect(reports.createIndex).toHaveBeenCalledWith({ expires: 1 }, { expireAfterSeconds: 0 });
  const { 'market-v1': marker, ...rest } = Object.fromEntries(stored);
  expect(marker.expires).toBeUndefined();
  for (const doc of Object.values(rest)) expect(doc.expires).toEqual(new Date(now + day));
  jest.mocked(Date.now).mockReturnValue(now + day + 1);
  expect(await latestMarketReports(db)).toBeNull();
});

it('counts an ad once when it moves to another district during the read', async () => {
  ads = ads.slice(0, 300);
  const moved = ads.find(ad => ad.bezirk === '1010')!;
  onPart = district => { if (district === '1020') moved.bezirk = '1020'; };
  expect(await publishMarketReports(db)).toEqual({ ads: 300, reports: 96 });
  expect(parts.reduce((sum, n) => sum + n, 0)).toBe(301);
});

it('puts 50 m² in medium and 80 m² in large', () => {
  const sizes = (area_m2: number) => (Object.keys(areas) as Size[]).filter(size => sizeFilter(size)({ area_m2 }));
  expect([49.9, 50, 79.9, 80].map(sizes)).toEqual([['all', 'small'], ['all', 'medium'], ['all', 'medium'], ['all', 'large']]);
});
