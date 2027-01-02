import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import { AsyncLocalStorage } from 'node:async_hooks';
import type { Db, Document } from 'mongodb';
import type { RankingPreferences } from './purchase-ranking';
import { cityCheck } from './ranked-purchases';
import { topListings } from './top-listings';
import { mapListings } from './map-listings';
import { listingLocation } from './listing-location';
import { publishRankings, districtMedians, districtTrend, listingAssessment, rankedPurchases } from './ranked-purchases';

const mockPlaces = new Map<string, Document>();
jest.mock('./purchase-walks', () => ({ atEntrance: (id: string) => mockPlaces.get(id) ?? {} }));

const mockCache = new Map<string, unknown>();
const mockInside = new AsyncLocalStorage<boolean>();
// Next never reads the cache for a call nested in another cached function.
jest.mock('next/cache', () => ({ revalidateTag: jest.fn(), unstable_cache: (load: () => Promise<unknown>, key: string[]) => async () => {
  if (!mockInside.getStore() && mockCache.has(key.join())) return mockCache.get(key.join());
  const value = await mockInside.run(true, load);
  mockCache.set(key.join(), value);
  return value;
} }));

// Database fixture supplies the current distinct homes and filtered observations.
// Only the route data is synthetic. Resolve actual Vienna entrances and run the
// purchase search, including comparison, preference, minimum and paging.
const stored = new Map<string, Document>();
const snapshots = {
  async findOne({ _id }: Document) { return stored.get(_id); },
  async insertOne(doc: Document) { stored.set(doc._id, doc); },
  async replaceOne({ _id }: Document, doc: Document) { stored.set(_id, doc); },
  async createIndex() {}, async updateMany() {},
};
function database(homes: Document[], market: Document[], withdrawn: Document[] = []) {
  const revision = (row: Document) => JSON.stringify([row.price_total, row.purchase_description]);
  const byId = (rows: Document[], ids: unknown[]) => rows.filter(ad => ids.map(String).includes(ad._id));
  const collection = { aggregate: (stages: Document[]) => ({ toArray: async () => {
    const { _id, $or, bezirk } = stages[0].$match;
    // MongoDB returns only the matches of this expression, never the whole text of a withdrawn ad.
    if (stages[1].$match?.$and) return withdrawn.map(ad => ({ ...ad, ...Object.fromEntries(
      ['description', 'purchase_description'].map(field => [field, [...String(ad[field] ?? '').matchAll(
        new RegExp(stages.at(-1)!.$project[field].$map.input.$regexFindAll.regex, 'gi'))].map(match => match[0])])) }));
    // The market is grouped by home. Later queries look up its homes by ID. None of them has a property ID.
    const wanted: unknown[] | undefined = (_id ?? $or?.[0]._id)?.$in;
    const found = (wanted ? byId(homes, wanted) : market.filter(ad => bezirk?.$in.some((code: unknown) =>
      code instanceof RegExp ? code.test(ad.bezirk) : code === ad.bezirk))).map((ad): Document => ({ ...ad, terms_revision: revision(ad) }));
    return stages.at(-1)!.$group ? [{ ids: found.map(ad => ad._id), revisions: found.map(revision),
      projects: found.map(ad => ad.parent_project_id ?? null) }] : found;
  } }), find: ({ _id }: Document) => ({ toArray: async () => byId(market, _id.$in) }) };
  return { collection: (name: string) => name === 'purchase_rankings' ? snapshots : collection } as unknown as Db;
}
function search(homes: Document[], sample: Document[] = [], prefs: RankingPreferences | null = {}, extra = '',
  market = [...homes, ...sample]) {
  return topListings(database(homes, market), new URLSearchParams('ranking=location&sort=score_desc&' + extra), prefs ?? undefined).then(x => x.page);
}

const longTitle = 'Kompakte Wohnung in ruhiger Lage nahe der U-Bahn';
const oid = (id: number) => String(id).padStart(24, '0');
const home = (id: number, number = id) => ({ _id: oid(id), title: 'Flat ' + id, address: 'Taborstraße ' + number,
  image_url: '/photo.jpg', bezirk: '1020', price_total: 400000, rooms: 3, area_m2: 80, work_required: false, parking_included: true });
function key(h: Document) {
  const point = listingLocation(h).coordinates!;
  return [point.lat, point.lon].map(n => n.toFixed(6)).join(',');
}
function place(h: Document, routes: Document = {}, id = 203) {
  mockPlaces.set(key(h), { id, name: String(id), routes, green: 1 });
}
const walk = (...times: number[]) => times.map((minutes, site) => ({ name: 'Door ' + site, site, minutes }));
const sample = (n: number, projects = 4) => Array.from({ length: n }, (_, i) =>
  ({ ...home(100 + i, 9), parent_project_id: i % projects + 1 }));
const prefs = { districts: { '1020': 15 } };
const evidence = (h: Document, kind: string, level: string) => ({
  entrance: key(h), kind, level, confirmed: true, recurring: true, corroborated: true, source: 'survey', date: '2026-01-02',
});
const known = (h: Document) => [evidence(h, 'traffic', 'clear'), evidence(h, 'air', 'clear')];

beforeEach(() => mockPlaces.clear());

describe('location-led purchase search', () => {
  it('applies one area preference before paging, with private corrections isolated from the shared home', async () => {
    const a = { ...home(9), score: 99 }, b = { ...home(10), score: 1 };
    const c = { ...home(11), address: '1020 Wien', title: 'Taborstraße 10, 1020 Wien', ubahn_walk_minutes: 1 };
    place(a);
    place(b, { metro: walk(20) }, 201);
    const buyer = { districts: { '1020': 8 }, graetzl: { '203': 0, '201': 12 } };
    const result = await search([a, b, c], [], buyer, 'limit=1&min_score=15');
    expect(result).toMatchObject({ inventoryTotal: 1, nextOffset: null, listings: [{ _id: oid(10), score: 25.5 }] });
    const page = await search([c], [], buyer);
    expect(page.listings[0].score).toBeNull();
    expect(page.listings[0]).toMatchObject({ _id: oid(11), ranking: { preference: 8, graetzl: null, verified: false } });
    const corrected = await search([c], [], { ...buyer, addresses: { [oid(11)]: 'Taborstraße 9' } });
    expect(corrected.revision).not.toBe(page.revision);
    expect(corrected.listings[0].ranking).toMatchObject({ preference: 0, graetzlId: 203, verification: 'Walking route pending' });
    expect(JSON.stringify(corrected)).not.toContain('Taborstraße 9');
    expect((await search([c], [], buyer)).listings[0].ranking?.verification).toBe('Address needs verification');
  });

  it.each([[3, 12], [4, 11.7], [5, 11.4], [7, 9.6], [10, 6.6], [12, 4.2], [15, 1.8], [20, 0], [25, 0]])(
    'counts a routed %i-minute U-Bahn walk and keeps the remaining walks pending', async (minutes, expected) => {
      const row = { ...home(9), ubahn_walk_minutes: 1, hwb_value: 10 };
      place(row, { metro: walk(minutes) });
      const { listings } = await search([row]);
      expect(listings[0].ranking?.access[0].points).toBeCloseTo(expected);
      expect(listings[0].ranking).toMatchObject({ pending: 47, fixed: 12.5, confidence: 'low' });
      place(row);
      const unknown = (await search([row])).listings[0].ranking!;
      expect(unknown.access[0].points).toBeNull();
      expect(unknown.pending).toBe(59);
    });

  it('keeps second options separate and leaves only the missing share pending', async () => {
    const row = home(9);
    for (const [times, points, pending] of [[[4], 3.2, 55.8], [[4, 8], 3.6, 55], [[4, 15], 3.2, 55]] as const) {
      place(row, { supermarket: walk(...times) });
      const result = (await search([row])).listings[0].ranking!;
      expect(result.walking).toBeCloseTo(points);
      expect(result.pending).toBeCloseTo(pending);
    }
  });

  it('allows a 0.44-point lead to reverse and counts each serious loss once', async () => {
    const a = home(9), b = home(10);
    const shared = { transit: walk(5), park: walk(9), playground: walk(7), pharmacy: walk(8) };
    place(a, { ...shared, metro: walk(3), school: walk(12, 20), kindergarten: walk(10, 15), supermarket: walk(8, 15) });
    place(b, { ...shared, metro: walk(10), school: walk(4, 7), kindergarten: walk(4, 6), supermarket: walk(4, 8) }, 201);
    async function compare(...extra: Document[]) {
      return (await search([{ ...a, environmental_evidence: [...known(a), ...extra] },
        { ...b, environmental_evidence: known(b) }], [], prefs)).listings;
    }
    const [first, second] = await compare();
    expect(first.score! - second.score!).toBeCloseTo(.44);
    expect((await compare(evidence(a, 'traffic', 'moderate')))[0]._id).toBe(oid(10));
    const noise = evidence(a, 'traffic', 'severe');
    const severe = await compare(noise, noise, evidence(a, 'nightlife', 'high'));
    expect(first.score! - severe[1].score!).toBeCloseTo(10);
    const capped = await compare(noise, evidence(a, 'air', 'severe'), evidence(a, 'flood', 'high'));
    expect(first.score! - capped[1].score!).toBeCloseTo(20);
    expect(capped[1].ranking?.surroundings.warnings).toHaveLength(3);
    const uncertain = await compare({ ...noise, confirmed: false });
    expect(uncertain[0].score).toBe(first.score);
  });

  it('requires independent projects and uses equal project weights for both quantiles', async () => {
    const h = home(9);
    place(h);
    const value = async (rows: Document[]) =>
      (await search([h, ...rows])).listings.find(row => row._id === h._id)!.ranking!.value;
    expect((await value(sample(8, 1))).points).toBeNull();
    expect((await value(sample(14, 1))).points).toBeNull();
    expect(await value(sample(15, 1))).toMatchObject({ scope: 'District', points: 15 });
    expect(await value(sample(8))).toMatchObject({ scope: 'Grätzl', points: 15 });
    const seven = sample(7);
    for (const other of [{ ...h, _id: oid(99) }, { ...home(20, 9), description: 'Auf Pachtgrund' },
      { ...home(20, 9), available_from: 'unbefristet vermietet' }, { ...home(20, 9), title: 'Preis auf Anfrage' }]) {
      expect((await value([...seven, other])).points).toBeNull();
    }
    const skew = sample(10).map((x, i) => ({ ...x, parent_project_id: Math.min(i + 1, 4),
      price_total: i < 3 ? 400000 : 600000 }));
    expect(await value(skew)).toMatchObject({ median: 5000, lower: 5000, count: 10 });
  });

  it('keeps the discount filter and ranking on the same priced inventory across revisions', async () => {
    const flat = { ...home(1, 9), bezirk: '02', price_total: 320000, description: 'Grundriss auf Anfrage' };
    const enquiry = { ...home(2), title: 'Preis auf Anfrage', price_total: 900000 };
    const other = { ...home(3), price_total: 480000, description: 'Besichtigung nach Vereinbarung' };
    const run = (pct: number) => search([flat, enquiry, other], sample(8), {}, 'below_avg_pct=' + pct);
    const first = await run(20);
    expect(first).toMatchObject({ inventoryTotal: 1, listings: [{ _id: oid(1), bezirk: '1020', coordinate_source: 'exact', price_vs_avg_pct: -20 }] });
    expect((await run(21)).inventoryTotal).toBe(0);
    flat.price_total = 310000;
    expect((await run(20)).revision).not.toEqual(first.revision);
  });

  it.each([
    ['an open-ended tenancy', 'Unbefristet vermietet.', 'include_indefinitely_rented=true', { possession: 'open_ended_tenancy' }],
    ['leased land', 'Auf Pachtgrund.', 'include_leasehold=true', { leasehold_disclosed: true }],
    ['a future completion', 'Fertigstellung: Q4 2099.', '', { completion: expect.anything() }],
  ])('withholds the median comparison and discount match for %s', async (_, purchase_description, optIn, facts) => {
    const eligible = { ...home(1, 9), price_total: 320000 };
    const excluded = { ...eligible, ...home(2, 10), price_total: 320000, purchase_description };
    for (const [peers, pct] of [[10, -20], [9, null]] as const) {
      // The eligible flat is one of the comparable homes. The excluded one is not.
      const homes = [eligible, excluded, ...sample(peers - 1)];
      const db = database(homes, homes);
      const detail = async (ad: Document) => (await listingAssessment(db, ad)).check;
      expect(await detail(eligible)).toMatchObject({ price_vs_avg_pct: pct, price_sample: { n: peers, median: 5000 } });
      expect(await detail(excluded)).toMatchObject({ price_vs_avg_pct: null, price_sample: { n: peers, median: 5000 } });
      for (const load of [
        async (query: string) => (await topListings(db, new URLSearchParams(query))).page.listings,
        async (query: string) => (await mapListings(db, new URLSearchParams(query + '&bounds=48.1,16.2,48.3,16.6'))).rows,
      ]) {
        const query = 'district=1020&' + optIn;
        expect((await load(query + '&below_avg_pct=10')).map(row => row._id)).toEqual(pct ? [eligible._id] : []);
        expect((await load(query)).find(row => row._id === excluded._id)).toMatchObject({ price_vs_avg_pct: null, ...facts });
      }
    }
  });

  it('withholds concurrent reprices until the price and ranking can be updated together', async () => {
    const current = { ...home(9), price_total: 320000 };
    const previous = { ...current, price_total: 350000 };
    const inventory = [previous, ...sample(15)];
    const page = await search([current], [], {}, 'max_price=400000', inventory);
    expect(page.listings).toEqual([]);
    const letHome = { ...previous, purchase_description: 'Unbefristet vermietet.' };
    expect((await search([letHome], [], {}, 'max_price=400000', inventory)).listings).toEqual([]);
    const updated = await search([current], sample(15), {}, 'max_price=400000');
    expect(updated.listings[0]).toMatchObject({ price_total: 320000, ranking: { value: { rate: 4000, points: 30 } } });
  });

  it('applies the bank equity cap separately from cash including fees', async () => {
    const row = { ...home(9), estimated_down_pct: 20, estimated_equity_eur: 80000 };
    expect((await search([home(10)], [], {}, 'ltv=auto&max_equity=0')).listings).toHaveLength(1);
    expect((await search([row], [], {}, 'ltv=auto&max_equity=80000')).listings).toHaveLength(1);
    expect((await search([row], [], {}, 'ltv=auto&max_equity=79999')).listings).toHaveLength(0);
    expect((await search([row], [], {}, 'ltv=80&max_equity=80000')).listings).toHaveLength(0);
  });

  it('checks a discarded same-source copy before showing prepared terms on the list and detail', async () => {
    const shown = { ...home(9), title: 'Top 7', source_enum: 'willhaben', availability_status: 'vacant' };
    const duplicate = { ...shown, _id: oid(10), availability_status: null };
    const changed = { ...duplicate, processed_at: 1700000010, purchase_description: 'Unbefristet vermietet.' };
    const info = jest.spyOn(console, 'info').mockImplementation(() => {});
    process.env.VERCEL = '1';
    try {
      stored.clear();
      await publishRankings(database([], [shown, duplicate]));
      expect((await search([shown, duplicate], [], {}, 'sources=willhaben')).listings).toHaveLength(1);
      expect((await search([shown, changed], [], {}, 'sources=willhaben')).listings).toHaveLength(0);
      // Both ads can be rescraped between the initial detail read and the district reload.
      const current = [{ ...shown, processed_at: changed.processed_at - 1, estimated_down_pct: 32 }, changed];
      for (const published of [false, true]) {
        if (published) await publishRankings(database([], current));
        const result = await listingAssessment(database(current, current), {
          ...shown, terms_revision: JSON.stringify([shown.price_total, null]),
        });
        expect(result.row).toMatchObject({ _id: shown._id, possession: 'open_ended_tenancy', price_excluded: true,
          estimated_down_pct: 32 });
      }
    } finally { delete process.env.VERCEL; info.mockRestore(); }
  });

  it('keeps the latest bank estimate after an otherwise unchanged rescrape', async () => {
    const previous = { ...home(9), processed_at: 1700000000, estimated_down_pct: 20 };
    const current = { ...previous, processed_at: 1700000020, estimated_down_pct: 32,
      terms_revision: JSON.stringify([previous.price_total, null]) };
    const { row } = await listingAssessment(database([current], [previous]), current);
    expect(row.estimated_down_pct).toBe(32);
  });

  it('ignores a previous schema and computes the market with current terms', async () => {
    process.env.VERCEL = '1';
    try {
      stored.clear();
      stored.set('buyer-v3', { generation: 'incompatible' });
      const read = jest.spyOn(snapshots, 'findOne');
      try {
        expect((await search([home(9)], [], {}, 'district=1020')).listings).toHaveLength(1);
        expect(read).not.toHaveBeenCalledWith({ _id: 'buyer-v3' }, expect.anything());
      } finally { read.mockRestore(); }
    } finally { delete process.env.VERCEL; }
  });

  it('serves every search from the prepared market, but never a home that has since been sold', async () => {
    const [sold, near, far] = [home(9), home(10), home(11)];
    place(sold, { metro: walk(3) });
    place(near, { metro: walk(5) });
    place(far, {}, 201);
    process.env.VERCEL = '1';
    try {
      stored.clear();
      const info = jest.spyOn(console, 'info').mockImplementation(() => {});
      const market = [sold, near, far, ...sample(15)];
      await publishRankings(database([], market));
      info.mockRestore();
      // The free district prices use the same prepared market.
      const medians = await districtMedians(database([], []));
      expect(medians).toHaveLength(23);
      expect(medians).toContainEqual({ id: '1020', live: { n: market.length, median: expect.any(Number) } });
      // The market is empty from here on, so any second download would lose these scores.
      const personal = await search([near, far], [], { graetzl: { '203': 15 } }, 'limit=2', []);
      expect(personal).toMatchObject({ inventoryTotal: 2, nextOffset: null, listings: [{ _id: near._id }, { _id: far._id }] });
      expect(personal.listings[1].ranking).toMatchObject({ preference: 8, value: { count: 17, points: 15 } });
      // The default page has a cache of its own.
      const shared = await search([near, far], [], null, 'limit=40', []);
      expect(shared.listings[0].ranking).toMatchObject({ preference: 8, value: { scope: 'Grätzl', count: 16 } });
      // A withdrawal moves the next page, so the list must restart.
      const after = await search([far], [], { graetzl: { '203': 15 } }, 'limit=2', []);
      expect(after.revision).not.toBe(personal.revision);
    } finally {
      delete process.env.VERCEL;
      mockCache.clear();
    }
  });

  describe('citywide search', () => {
    const flat = (id: number, address: string, price_total: number, unit_number?: string) =>
      ({ ...home(id), address: address + ', 1020 Wien', price_total, unit_number });
    const market = Array.from({ length: 1020 }, (_, i) => flat(1000 + i, 'Testgasse ' + (i + 1), 300000 + i * 500));
    const ids = (rows: { _id: string }[]) => rows.map(row => row._id);
    const params = (offset = 0, limit = 3) => new URLSearchParams(`sort=price_asc&limit=${limit}&offset=${offset}`);
    const publish = async (ads: Document[]) => {
      const info = jest.spyOn(console, 'info').mockImplementation(() => {});
      await publishRankings(database([], ads));
      info.mockRestore();
    };
    // Counts the ads that a search reads again, and its queries.
    const page = async (homes: Document[], offset = 0, limit = 3) => {
      const db = database(homes, []);
      const listings = db.collection('listings');
      const aggregate = listings.aggregate as (stages?: Document[]) => ReturnType<typeof listings.aggregate>;
      const checked: number[] = [];
      jest.spyOn(listings, 'aggregate').mockImplementation(((stages: Document[]) => {
        checked.push(stages[0].$match._id.$in.length);
        return aggregate(stages);
      }) as never);
      const result = await topListings(db, params(offset, limit));
      return { ...result.page, checked: checked.reduce((a, b) => a + b, 0), queries: checked.length };
    };
    beforeEach(() => {
      process.env.VERCEL = '1';
      stored.clear();
      mockCache.clear();
    });
    afterEach(() => {
      delete process.env.VERCEL;
      mockCache.clear();
    });

    it('shares one check between the searches of a job for a minute', async () => {
      await publish(market);
      let live: typeof market = [{ ...market[0], price_total: 295000 }, ...market.slice(2)];
      const read = jest.fn(async (id: { $in: unknown[] }) => live.filter(ad => id.$in.map(String).includes(ad._id)));
      const db = database(market, []);
      const listings = db.collection('listings');
      jest.spyOn(listings, 'aggregate').mockImplementation(((stages: Document[]) => ({ toArray: async () => {
        const found = await read(stages[0].$match._id);
        return [{ ids: found.map(ad => ad._id), revisions: found.map(ad => JSON.stringify([ad.price_total, null])) }];
      } })) as never);
      const check = cityCheck(db);
      const found = async (options = {}) => ids((await rankedPurchases(db, params(), {}, options)).homes as { _id: string }[]);
      const clock = jest.spyOn(Date, 'now');
      const now = Date.now();
      try {
        // The repriced and the sold home are left out, as in a search with its own check.
        const own = await found();
        expect(own).toEqual(ids(market.slice(2)));
        const queries = read.mock.calls.length;
        expect(await found({ cityCheck: check })).toEqual(own);
        expect(await found({ cityCheck: check })).toEqual(own);
        expect(read).toHaveBeenCalledTimes(2 * queries);
        live = live.slice(2);
        clock.mockReturnValue(now + 61_000);
        expect(await found({ cityCheck: check })).toEqual(ids(market.slice(3)));
        // A failed check is not shared.
        clock.mockReturnValue(now + 122_000);
        read.mockRejectedValueOnce(new Error('Database gone'));
        await expect(found({ cityCheck: check })).rejects.toThrow('Database gone');
        expect(await found({ cityCheck: check })).toEqual(ids(market.slice(3)));
      } finally { clock.mockRestore(); }
    });

    it('shares one check between searches, but checks every home on the page', async () => {
      await publish(market);
      const first = await page(market);
      expect(first.checked).toBeGreaterThanOrEqual(1020);
      const all = ids((await page(market, 0, 100)).listings);
      expect(ids(first.listings)).toEqual(all.slice(0, 3));

      // Two homes on the second page were sold since the shared check. The page fills up from the next ones.
      const left = market.filter(ad => ![all[3], all[5]].includes(ad._id));
      const second = await page(left, 3);
      expect(second.checked).toBeLessThan(30);
      expect(ids(second.listings)).toEqual([all[4], all[6], all[7]]);
      expect(second).toMatchObject({ inventoryTotal: first.inventoryTotal! - 2, nextOffset: 8, revision: first.revision });
      expect(ids((await page(left, second.nextOffset!)).listings)).toEqual(all.slice(8, 11));

      // Callers without a page, such as alerts, never use the shared check.
      const { homes } = await rankedPurchases(database(left, []), params());
      expect(homes).toHaveLength(1018);
      // A long run of sold homes takes a few queries, not one each.
      const late = await page(market.slice(60), 0, 1);
      expect(ids(late.listings)).toEqual([all[60]]);
      expect(late.queries).toBeLessThan(50);
    });

    it('checks every flat and linked ad behind a card', async () => {
      const [cheap, dear] = [flat(1, 'Hausgasse 1', 290000, '1'), flat(2, 'Hausgasse 1', 291000, '2')];
      const [linked, copy] = [flat(3, 'Hausgasse 2', 292000, '1'), flat(4, 'Hausgasse 2', 292000, '1')];
      const homes = [cheap, dear, linked, copy, ...market];
      await publish(homes);
      const before = await page(homes);
      expect(before.listings).toMatchObject([{ _id: cheap._id, unit_count: 2 }, { _id: linked._id }, { _id: market[0]._id }]);
      expect((await page(homes.filter(ad => ad !== dear))).listings[0]).toMatchObject({ _id: cheap._id, unit_count: 1 });
      const after = await page([dear, linked, { ...copy, price_total: 280000 }, ...market]);
      expect(after.listings).toMatchObject([{ _id: dear._id, unit_count: 1, lowest_owner_price: 291000 },
        { _id: market[0]._id }, { _id: market[1]._id }]);
    });

    it('checks the city again for a new ranking', async () => {
      await publish(market);
      const repriced = [{ ...market[0], price_total: 295000 }, ...market.slice(1)];
      expect(ids((await page(repriced)).listings)).toEqual(ids(market.slice(1, 4)));
      await publish(repriced);
      expect((await page(repriced)).listings[0]).toMatchObject({ _id: market[0]._id, price_total: 295000 });
    });
  });

  it('compares months on the homes and median of the cards', async () => {
    const month = (ago: number) => {
      const date = new Date();
      return Date.UTC(date.getUTCFullYear(), date.getUTCMonth() - ago, 15, 12) / 1000;
    };
    const seen = (id: number, ago: number, extra = {}) => ({ ...home(id), first_scraped_at: month(ago), processed_at: Date.now() / 1000, ...extra });
    const market = [seen(1, 3), seen(2, 3, { price_total: 480000 }), seen(3, 3, { price_total: 1200000 }), seen(4, 2), seen(5, 14),
      // None of these is a price an owner-occupier can compare with.
      seen(6, 2, { title: 'Anlegerwohnung', price_total: 200000 }), seen(7, 2, { title: 'Unbefristet vermietet', price_total: 200000 }),
      seen(8, 2, { title: 'Baurecht', price_total: 200000 })];
    const label = (ago: number) => new Date(month(ago) * 1000).toISOString().slice(0, 7);
    expect(await districtTrend(database([], market), '1020')).toEqual([
      { ym: label(3), median_per_m2: 6000, count: 3 }, { ym: label(2), median_per_m2: 5000, count: 1 }]);
    const [{ live }] = (await districtMedians(database([], market)))!.filter(row => row.id === '1020');
    expect(live).toEqual({ n: 5, median: 5000 });
  });

  it('keeps the previous complete market if a new district payload cannot be read', async () => {
    const near = home(9);
    place(near, { metro: walk(5) });
    const error = jest.spyOn(console, 'error').mockImplementation(() => {});
    const info = jest.spyOn(console, 'info').mockImplementation(() => {});
    process.env.VERCEL = '1';
    try {
      stored.clear();
      await publishRankings(database([], [near]));
      await publishRankings(database([], [home(10)]));
      stored.delete(stored.get('buyer-v4')!.generation + '/1020');
      const page = await search([near], [], prefs, 'max_price=400000', []);
      expect(page.listings[0]).toMatchObject({ _id: near._id, ubahn_walk_minutes: 5, ranking: { preference: 15 } });
      expect(error).toHaveBeenCalled();
    } finally { delete process.env.VERCEL; error.mockRestore(); info.mockRestore(); }
  });

  it('lists the newest home first in the current and the previous generation, before cutting the page', async () => {
    const now = Math.floor(Date.now() / 1000);
    const days = (n: number) => now - n * 86400;
    const dated = (id: number, age: number, extra = {}) => ({ ...home(id), first_scraped_at: days(age), processed_at: now, ...extra });
    const older = Array.from({ length: 25 }, (_, i) => dated(i + 1, 12 + i % 3));
    for (const flat of older) place(flat, { metro: walk(3) });
    const fresh = dated(40, 1, { title: 'New flat', address: '1020 Wien' });
    // Shown as two days old, although a withdrawn ad for the same door had a price in October.
    const relisted = dated(41, 2, { title: 'Wohnung Top 4', address: 'Taborstraße 40' });
    const old = { ...relisted, _id: oid(42), title: 'Altbau', description: 'Sanierter Altbau. Die Wohnung Top 4 ist hell.', price_total: 450000,
      first_scraped_at: days(60), price_history: [{ price_total: 470000, recorded_at: days(72) }] };
    const undated = { ...home(43), processed_at: now };
    const market = [undated, relisted, ...older, fresh];
    const errors = jest.spyOn(console, 'error').mockImplementation(() => {});
    const info = jest.spyOn(console, 'info').mockImplementation(() => {});
    process.env.VERCEL = '1';
    try {
      stored.clear();
      stored.set('buyer-v3', { generation: 'old-dates' });
      await publishRankings(database([], market, [old]));
      expect(stored.get('buyer-v4')!.previous).toBeUndefined();
      const check = async () => {
        const page = async (query: string) => (await topListings(database(market, []), new URLSearchParams(query))).page;
        const top = await page('sort=date_desc&limit=20');
        expect(top).toMatchObject({ inventoryTotal: 28, listings: expect.any(Array) });
        expect(top.listings[0]._id).toBe(fresh._id);
        expect((await page('sort=score_desc&limit=20&max_price=400000')).listings.map(row => row._id)).not.toContain(fresh._id);
        const all = (await page('sort=date_desc&limit=100')).listings;
        expect(all.slice(0, 20).map(row => row._id)).toEqual(top.listings.map(row => row._id));
        const dates = all.map(row => Number(row.first_scraped_at));
        expect(dates).toEqual([...dates].sort((a, b) => b - a));
        // The current price stays, only the date comes from the withdrawn ad.
        expect(all.at(-2)).toMatchObject({ _id: relisted._id, first_scraped_at: days(72), price_total: 400000 });
        expect(all.at(-1)).toMatchObject({ _id: undated._id, first_scraped_at: null });
      };
      await check();
      const first = stored.get('buyer-v4')!.generation;
      // The next generation refreshes every ad and loses a district, so searches fall back to the previous one.
      await publishRankings(database([], market.map(row => ({ ...row, processed_at: now + 60 })), [old]));
      await check();
      const { generation, previous } = stored.get('buyer-v4')!;
      expect(previous).toBe(first);
      stored.delete(generation + '/1020');
      await check();
      // An ad refreshed after the ranking keeps the home's date on its own page.
      const ad = { ...relisted, processed_at: now + 120 };
      expect((await listingAssessment(database([ad], []), ad)).row.first_scraped_at).toBe(days(72));
    } finally { delete process.env.VERCEL; errors.mockRestore(); info.mockRestore(); }
  });

  it.each([
    ['the same staircase', { description: 'Stiege 2, Top 4' }, { purchase_description: 'Stiege 2, Top 4' }, true],
    ['another staircase', { description: 'Stiege 1, Top 4' }, { purchase_description: 'Stiege 2, Top 4' }, false],
    ['the ground floor', { description: 'Die Wohnung liegt im Erdgeschoß.' }, { description: 'Die Wohnung liegt im Erdgeschoß.' }, true],
    ['two storeys', { description: 'Maisonette, EG + 1. OG' }, { description: 'Maisonette, EG + 1. OG' }, true],
    ['a floor in words', { title: longTitle, description: 'Im dritten Stock.', area_m2: 71.5, source: 's' }, { title: longTitle, floor: 2, area_m2: 71.5, source: 's' }, false],
    ['three rooms', { description: 'Top 3-Zimmer Wohnung', area_m2: 71 }, { description: 'Top 3-Zimmer Neubau' }, false],
  ])('reads %s from the text of a withdrawn ad', async (_, past, now, matches) => {
    const ad = { ...home(50), title: 'Helle Wohnung', first_scraped_at: 1780000000, processed_at: 1790000000 };
    const db = database([], [{ ...ad, ...now }], [{ ...ad, _id: oid(51), price_total: 420000, first_scraped_at: 1760000000, ...past }]);
    const { row } = await listingAssessment(db, { ...ad, ...now });
    expect(row).toMatchObject({ price_total: 400000, first_scraped_at: matches ? 1760000000 : 1780000000 });
  });

  it.each([['adds', undefined, 2], ['omits', 2, undefined]])('does not call a repost that %s the floor a new home', async (_, before, after) => {
    const ad = { ...home(50), title: longTitle, rooms: 2, area_m2: 60.75, source_enum: 'willhaben',
      floor: after, price_total: 254200, first_scraped_at: 1699000000, processed_at: 1700000000 };
    const old = { ...ad, _id: oid(51), floor: before, price_total: 285000, first_scraped_at: 1690000000 };
    const find = async (withdrawn: Document[], since: number) => (await rankedPurchases(database([ad], [ad], withdrawn),
      new URLSearchParams('district=1020'), {}, { since })).homes;
    // Without the withdrawn ad, the same cutoff finds the repost.
    expect(await find([], 1695000000)).toHaveLength(1);
    expect(await find([old], 1695000000)).toEqual([]);
    expect(await find([old], 1689000000)).toMatchObject([{ _id: ad._id, first_scraped_at: 1690000000, price_total: 254200 }]);
  });

  it('uses the comparison price only once, and requires strict evidence for exceptional value', async () => {
    const h = home(9);
    place(h);
    async function check(patch: Document, rows = sample(8)) {
      return (await search([{ ...h, ...patch }], rows)).listings[0].ranking!;
    }
    expect((await check({ price_total: 340000 })).value).toMatchObject({ exceptional: true, points: 27 });
    expect((await check({ price_total: 340000, unresolved_costs: true })).value.exceptional).toBe(false);
    const equal = sample(8).map(x => ({ ...x, price_total: x.parent_project_id <= 2 ? 340000 : 460000 }));
    expect((await check({ price_total: 340000 }, equal)).value.exceptional).toBe(false);
    const mixed = sample(9);
    Object.assign(mixed[0], { parking_included: null, work_required: null });
    const adjustments = { price_total: 350000, required_work_eur: 40000, work_required: true,
      parking_included: false, compulsory_parking_eur: 20000 };
    expect((await check(adjustments)).value).toMatchObject({ adjustment: 60000, rate: 5125, points: 12.75 });
    expect((await check(adjustments, mixed)).value).toMatchObject({ adjustment: 60000, count: 8 });
    expect((await check(adjustments, mixed.slice(0, 8))).value.points).toBeNull();
    const repairs = sample(8).map(x => ({ ...x, work_required: true, required_work_eur: 10000 }));
    const work = (cost: number) => check({ work_required: true, required_work_eur: cost }, repairs);
    expect((await work(100000)).value).toMatchObject({ adjustment: 100000, rate: 6250, median: 5125 });
    expect((await work(10000)).value).toMatchObject({ adjustment: 0, rate: 5000, median: 5000 });
    const neutral = await check({ hwb_value: 500, energy_class: 'G', renovation_needed_rating: 100, street_view: 1 });
    expect(neutral).toEqual(await check({}));
  });
});
