import { afterAll, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { ObjectId, type Db, type Document } from 'mongodb';
import { listingAssessment, loadMarket, publishRankings, rankedPurchases } from './ranked-purchases';
import { buyerAd, earliest, reconciledLifts } from './purchase-homes';
import { preparedMarkets } from './ranking-snapshot';

// An in-memory listings collection that applies the ID, property, district and availability filters
// and records every read, so a test can tell the small reload from the full one. A bounded read asks for
// certain ads, or gets nothing but IDs and revisions for a district. The full reload is not bounded.
type Read = { bounded: boolean; comparison?: boolean };
let ads: Document[], reads: Read[], stored: Map<string, Document>, failReads: boolean;

const revision = (ad: Document) => JSON.stringify([ad.price_total, ad.price_on_request, ad.title, ad.description, ad.purchase_description,
  ad.availability_status, ad.leasehold, ad.address, ad.unit_number, ad.property_id, ad.bezirk, ad.area_m2]);
// The revision covers the published size. Readers get the corrected one.
const observe = (ad: Document): Document => ({ ...structuredClone({ ...ad, _id: null }), _id: ad._id, terms_revision: revision(ad),
  copy_revision: JSON.stringify([revision(ad), ad.lift_present, ad.rooms, ad.floor, ad.floor_level, ad.source_enum, ad.parent_project_id, ad.purchase_area]),
  area_m2: ad.purchase_area?.living_m2 ?? ad.area_m2 });
function matches(ad: Document, only: Document): boolean {
  if (only.$or && !only.$or.some((part: Document) => matches(ad, part))) return false;
  if (only._id?.$in && !only._id.$in.some((id: ObjectId) => ad._id.equals(id))) return false;
  return !only.property_id || only.property_id.$in.includes(ad.property_id);
}
const bounded = (only: Document): boolean => only._id || only.property_id || only.$or?.every(bounded);

function open(onLinkedRead?: () => void): Db {
  const answer = (rows: () => Document[]) => ({ toArray: async () => {
    if (failReads) throw new Error('Database unavailable');
    return rows();
  } });
  const listings = {
    aggregate(stages: Document[]) {
      const [first] = stages.map(stage => stage.$match);
      const linked = first.$or?.some?.((part: Document) => part._id);
      if (linked) onLinkedRead?.();
      const narrow = !!bounded(first) || !!linked;
      const group = stages.at(-1)!.$group;
      reads.push({ bounded: narrow || !!group, comparison: !narrow && !!group?.projects });
      // Withdrawn ads only date a home. Only the ranking and the live market read them.
      const past = stages[1]?.$match?.$and;
      const found = () => ads.filter(ad => !ad.withdrawn === !past && (!narrow || matches(ad, first)) &&
        (first._id || (first.$nor && !ad.bezirk) || stages.some(stage => stage.$match?.bezirk?.$in?.includes(Number(ad.bezirk))))).map(observe)
        .map(ad => past ? { ...ad, description: [], purchase_description: [ad.purchase_description ?? ''] } : ad);
      return answer(() => group
        ? [{ ids: found().map(ad => ad._id), revisions: found().map(ad => ad.terms_revision),
          projects: found().map(ad => ad.parent_project_id ?? null), copies: found().map(ad => ad.copy_revision) }] : found());
    },
    find(query: Document) {
      reads.push({ bounded: !!bounded(query) });
      return answer(() => ads.filter(ad => matches(ad, { _id: query._id, property_id: query.property_id })).map(observe));
    },
  };
  const snapshots = {
    async findOne({ _id }: Document) { return stored.get(_id); },
    async insertOne(doc: Document) { stored.set(doc._id, doc); },
    async replaceOne({ _id }: Document, doc: Document) { stored.set(_id, doc); },
    async createIndex() {}, async updateMany() {},
  };
  return { collection: (name: string) => name === 'purchase_rankings' ? snapshots : listings } as unknown as Db;
}

const now = Math.floor(Date.now() / 1000);
let serial = 0;
const at = (seconds: number) => new ObjectId(Math.floor(seconds).toString(16).padStart(8, '0') + (++serial).toString(16).padStart(16, '0'));
const ad = (patch: Document = {}): Document => ({ _id: at(now - 86400), title: 'Wohnung Top 7', address: 'Taborstraße 9', bezirk: '1020',
  source_enum: 'willhaben', price_total: 400000, area_m2: 80, rooms: 3, url: 'https://example.org/' + serial,
  processed_at: now - 7200, first_scraped_at: now - 86400, work_required: false, parking_included: true, ...patch });
const others = () => Array.from({ length: 16 }, (_, i) => ad({ title: 'Haus Top ' + (100 + i), price_total: 400000 + i * 1000, parent_project_id: i % 5 + 1 }));

async function publish(...rows: Document[]) {
  ads = rows;
  await publishRankings(open());
  reads = [];
}
const rescrape = (row: Document, patch: Document) => Object.assign(row, { processed_at: now - 60 }, patch);
const view = (row: Document, db = open()) => listingAssessment(db, observe(row));
// What the page shows after reading the whole district again.
async function viewFull(ad: Document) {
  const [id, district, current] = [String(ad._id), ad.bezirk ?? 'unknown', buyerAd(observe(ad))];
  const market = await loadMarket(open(), district, AbortSignal.timeout(30_000), id);
  const row: Document = { ...current, ...market.rows.find(row => row._id === id), lift_present: reconciledLifts(market.ads!).get(id) };
  // The page never shows a home as newer than the ranking does.
  const [{ rows }] = await preparedMarkets(open(), [district], loadMarket);
  const known = rows.find(row => row._id === id) ?? rows.find(row => row.linked_terms?.some((copy: Document) => copy._id === id))
    ?? rows.find(row => row.home === current.home);
  return { row: { ...row, first_scraped_at: earliest(row.first_scraped_at, known?.first_scraped_at) } as Document };
}
const small = () => reads.every(read => read.bounded) && reads.some(read => read.comparison);
function facts(row: Document) {
  const { ranking, ...shown } = row;
  return JSON.parse(JSON.stringify(shown));
}
async function expectSmall(row: Document) {
  reads = [];
  const result = await view(row);
  // No read may cover a whole district.
  expect(reads.filter(read => !read.bounded)).toEqual([]);
  expect(small()).toBe(true);
  expect(facts(result.row)).toEqual(facts((await viewFull(row)).row));
  return result;
}

beforeEach(() => {
  process.env.VERCEL = '1';
  jest.spyOn(console, 'info').mockImplementation(() => {});
  [ads, reads, stored, failReads] = [[], [], new Map(), false];
});
afterAll(() => { delete process.env.VERCEL; });

function pair() {
  return [ad({ property_id: 'p' }), ad({ property_id: 'p', source_enum: 'immo_kurier', title: 'Schöne Wohnung' })];
}

it('shows a tenancy that a linked copy has gained', async () => {
  const [shown, copy] = pair();
  await publish(shown, copy, ...others());
  rescrape(copy, { purchase_description: 'Unbefristet vermietet.' });
  expect((await expectSmall(shown)).row).toMatchObject({ _id: String(shown._id), possession: 'open_ended_tenancy', price_excluded: true });
});

describe('a lift claim that changes after the ranking', () => {
  const search = async (query: string) => (await rankedPurchases(open(), new URLSearchParams('district=1020&' + query))).homes.map(row => row._id);
  const claims = (shown: Document) => ({ lift_present: true, image_url: '/photo.jpg', ...shown });
  const door = { title: 'Neu inseriert, Top 7', image_url: '/photo.jpg', source_enum: 'immo_sn' };
  const flat = { title: 'Helle Altbauwohnung mit Balkon in ruhiger Lage', area_m2: 71.5, image_url: '/photo.jpg' };

  it.each([
    ['Wohnung mit Balkon', 'Wohnung ohne Aufzug und mit Balkon'],
    ['Wohnung mit Balkon', 'Wohnung mit Balkon und ohne Aufzug'],
    ['Wohnung mit Balkon', 'Wohnung ohne Aufzug, mit Balkon'],
    ['Wohnung mit Balkon', 'Wohnung, ohne Aufzug, mit Balkon'],
    ['Wohnung, mit Balkon', 'Wohnung ohne Aufzug, mit Balkon'],
    ['Wohnung mit Balkon', 'Wohnung mit Balkon. Lift ist geplant'],
  ])('keeps a ranked flat after a lift edit from %s to %s', async (before, after) => {
    for (const first of [true, false]) {
      const shown = ad(claims({}));
      const copy = ad({ ...door, description: 'Helle ' + before + '.' });
      await publish(...(first ? [copy, shown] : [shown, copy]));
      expect(await search('sources=willhaben&lift=true')).toEqual([String(shown._id)]);
      rescrape(copy, { description: 'Helle ' + after + '.' });
      expect(await search('sources=willhaben')).toEqual([String(shown._id)]);
      expect(await search('sources=willhaben&lift=true')).toEqual([]);
      expect((await view(shown)).row.lift_present).toBeNull();
      rescrape(copy, { description: 'Helle ' + after + ' und unbefristet vermietet.' });
      expect(await search('sources=willhaben')).toEqual([]);
    }
  });

  it.each(['prepared', 'live'])('keeps a conflicting lift claim that arrives during the %s detail reload', async mode => {
    const [shown, copy] = pair();
    shown.lift_present = true;
    // Opening the older ad reloads the copies even without a prepared ranking.
    const older = ad({ property_id: 'p', processed_at: now - 9400, lift_present: true });
    await publish(shown, copy, older);
    if (mode === 'live') delete process.env.VERCEL;
    const db = open(() => rescrape(copy, { description: 'Kein Aufzug.' }));
    expect((await view(older, db)).row).toMatchObject({ _id: String(older._id), lift_present: null });
  });

  it('uses the disputed lift for comparables and the score cutoff before filtering the prepared results', async () => {
    const shown = ad(claims({}));
    const copy = ad({ ...door, description: 'Helle Wohnung mit Balkon.' });
    await publish(shown, copy, ...others().map(home => ({ ...home, lift_present: false })));
    const db = open();
    const results = async (minimum = 0) => (await rankedPurchases(db,
      new URLSearchParams('district=1020&sources=willhaben&min_score=' + minimum))).homes;
    expect(await results(50)).toEqual([]);
    rescrape(copy, { description: 'Helle Wohnung ohne Aufzug und mit Balkon.' });
    const detail = await view(shown, db);
    expect(detail.ranking.value.count).toBe(16);
    expect(await results()).toMatchObject([{ lift_present: null, score: detail.ranking.score, ranking: { value: { count: 16 } } }]);
    expect(await results(50)).toMatchObject([{ _id: String(shown._id) }]);
    // Returning to the original terms must also recover the original score on the same cached market.
    rescrape(copy, { description: 'Helle Wohnung mit Balkon.' });
    expect(await results()).toMatchObject([{ lift_present: true, ranking: { value: { count: 0 } } }]);
    expect(await results(50)).toEqual([]);
  });

  it('updates search and detail when a dispute changes which neighbours are comparable', async () => {
    const shown = ad(claims({}));
    // At 15 comparables the district can support a price assessment.
    const neighbours = others().slice(0, 15).map((home, i) => ({ ...home, parent_project_id: 1, lift_present: i !== 0 }));
    const copy = ad({ ...neighbours[0], _id: at(now - 3600), source_enum: 'immo_sn', lift_present: null,
      description: 'Helle Wohnung mit Balkon.' });
    await publish(shown, ...neighbours, copy);
    const db = open();
    const results = async () => (await rankedPurchases(db, new URLSearchParams('district=1020&min_score=50'))).homes;
    expect(await results()).toEqual([]);
    rescrape(copy, { description: 'Helle Wohnung mit Aufzug und mit Balkon.' });
    const detail = await view(shown, db);
    expect(detail.ranking.value.count).toBe(15);
    expect(await results()).toMatchObject([{ _id: String(shown._id), score: detail.ranking.score, lift_present: true }]);
    await publish(shown, ...neighbours, copy);
    copy.withdrawn = true;
    expect(await results()).toEqual([]);
    expect((await view(shown, db)).ranking.value.count).toBe(14);
  });

  it('recounts comparables when a withdrawal links two ads that agree about the lift', async () => {
    const shown = ad(claims({ title: 'Wohnung Top 30', address: 'Praterstraße 1', price_total: 300000 }));
    const offer = { ...flat, image_url: undefined, lift_present: true };
    const other = ad({ ...offer, address: 'Taborstraße 99', source_enum: 'findmyhome' });
    // The street-only ad could be either number 9 or 99 until one is withdrawn.
    await publish(shown, ad(offer), ad({ ...offer, address: 'Taborstraße', source_enum: 'immo_kurier' }), other,
      ...others().slice(0, 12).map(row => ({ ...row, parent_project_id: 1, lift_present: true })));
    const db = open();
    const results = async (minimum = 0) => (await rankedPurchases(db,
      new URLSearchParams('district=1020&min_score=' + minimum))).homes;
    for (const [withdrawn, count] of [[false, 15], [true, 13], [false, 15]] as const) {
      other.withdrawn = withdrawn;
      const detail = await view(shown, db);
      expect(detail.ranking.value.count).toBe(count);
      expect(await results()).toMatchObject([{ _id: String(shown._id), score: detail.ranking.score, ranking: { value: { count } } }]);
      expect(await results(50)).toHaveLength(withdrawn ? 0 : 1);
    }
  });

  it.each([
    ['', ''], ['!', ''], ['.', ''], ['!', 'Ohne Aufzug.'],
  ])('keeps differently priced relistings linked after adding “ohne Aufzug%s” %s', async (suffix, description) => {
    const shown = ad({ ...flat, lift_present: true });
    const copy = ad({ ...flat, price_total: 420000, source_enum: 'immo_kurier', lift_present: false });
    await publish(shown, copy);
    expect(await search('sources=willhaben&lift=true')).toEqual([]);
    rescrape(copy, { title: flat.title + ': ohne Aufzug' + suffix, description });
    for (const mode of ['prepared', 'republished', 'live']) {
      if (mode === 'republished') await publish(shown, copy);
      if (mode === 'live') delete process.env.VERCEL;
      expect(await search('sources=willhaben')).toEqual([String(shown._id)]);
      expect(await search('sources=willhaben&lift=true')).toEqual([]);
      for (const row of [shown, copy]) {
        expect((await view(row)).row).toMatchObject({ lift_present: null, price_total: row.price_total });
      }
    }
  });

  it.each(['prepared', 'live'])('keeps a distinctive headline link after a lift edit in %s search', async mode => {
    const shown = ad({ ...flat, unit_number: '7', lift_present: true });
    const copy = ad({ ...flat, address: 'Taborstraße', source_enum: 'immo_kurier', lift_present: false });
    await publish(shown, copy);
    if (mode === 'live') delete process.env.VERCEL;
    expect(await search('sources=willhaben&lift=true')).toEqual([]);
    rescrape(copy, { title: flat.title + ': ohne Aufzug' });
    expect(await search('sources=willhaben')).toEqual([String(shown._id)]);
    expect(await search('sources=willhaben&lift=true')).toEqual([]);
    for (const row of [shown, copy]) expect((await view(row)).row.lift_present).toBeNull();
  });

  it.each<[string, Document]>([
    ['another street', { address: 'Praterstraße' }], ['another door', { unit_number: '8' }],
    ['another floor', { floor: 3 }], ['the same publisher', { source_enum: 'willhaben' }],
  ])('does not use a lift edit to link a second offer from %s', async (_, difference) => {
    const shown = ad({ ...flat, unit_number: '7', floor: 2, lift_present: true });
    const other = ad({ ...flat, address: 'Taborstraße', floor: 2, source_enum: 'immo_kurier',
      title: flat.title + ': ohne Aufzug', ...difference });
    await publish(shown, other);
    expect(await search('sources=willhaben&lift=true')).toEqual([String(shown._id)]);
    expect((await view(shown)).row.lift_present).toBe(true);
  });

  it('keeps an exact portal match when only the full headline is distinctive', async () => {
    const title = 'Helle Wohnung mit Aufzug';
    const shown = ad({ ...flat, title, unit_number: '7', lift_present: true });
    const copy = ad({ ...flat, title, address: 'Taborstraße', source_enum: 'immo_kurier', lift_present: false });
    await publish(shown, copy);
    expect(await search('sources=willhaben&lift=true')).toEqual([]);
    expect((await view(shown)).row.lift_present).toBeNull();
  });

  it.each(['two withdrawals', 'no negative copy', 'new disclosure'])('checks a newly linked tenancy after %s', async scenario => {
    const shown = ad({ ...flat, unit_number: '7', lift_present: true });
    const copy = ad({ ...door, lift_present: false });
    const other = ad({ ...flat, source_enum: 'findmyhome', address: 'Taborstraße 99' });
    const rented = ad({ ...flat, source_enum: 'immo_kurier', address: 'Taborstraße', description: 'Unbefristet vermietet.' });
    await publish(shown, other, ...(scenario === 'no negative copy' ? [] : [copy]), ...(scenario === 'new disclosure' ? [] : [rented]));
    expect(await search('sources=willhaben')).toEqual([String(shown._id)]);
    // Without No. 99, the unnumbered publisher can only be referring to No. 9.
    if (scenario === 'new disclosure') ads.push(rented);
    other.withdrawn = copy.withdrawn = true;
    for (const query of ['', 'sources=willhaben', 'lift=true', 'lift=true&sources=willhaben']) expect(await search(query)).toEqual([]);
    const params = new URLSearchParams('district=1020&sources=willhaben&include_indefinitely_rented=true');
    expect((await rankedPurchases(open(), params)).homes).toMatchObject([
      { _id: String(shown._id), possession: 'open_ended_tenancy', lift_present: true },
    ]);
    expect(reads.every(read => read.bounded)).toBe(true);
    other.withdrawn = false;
    expect(await search('sources=willhaben')).toEqual([String(shown._id)]);
  });

  it('keeps the ranked offer after a withdrawal and checks a newer ad from the same portal', async () => {
    const shown = ad(claims({}));
    const copy = ad({ ...door, lift_present: false });
    await publish(shown, copy);
    expect(await search('lift=true')).toEqual([]);
    copy.withdrawn = true;
    expect(await search('lift=true')).toEqual([String(shown._id)]);
    const newer = ad(claims({ _id: at(now), processed_at: now - 5 }));
    ads.push(newer);
    for (const query of ['', 'sources=willhaben', 'lift=true', 'lift=true&sources=willhaben'])
      expect(await search(query)).toEqual([String(shown._id)]);
    rescrape(newer, { lift_present: false });
    expect(await search('sources=willhaben')).toEqual([String(shown._id)]);
    expect(await search('lift=true')).toEqual([]);
    rescrape(newer, { description: 'Unbefristet vermietet.' });
    expect(await search('sources=willhaben')).toEqual([]);
    expect(await search('include_indefinitely_rented=true')).toEqual([String(shown._id)]);
    rescrape(shown, { price_total: 450000 });
    expect(await search('include_indefinitely_rented=true')).toEqual([]);
  });

  it.each<[string, Document, number]>([
    ['asking price', { price_total: 450000 }, 450000],
    ['compulsory parking', { parking_treatment: 'required_extra', parking_eur: 30000 }, 430000],
  ])('withholds a superseded price when the newer ad changes the %s after withdrawal', async (_, change, total) => {
    const shown = ad(claims({}));
    const copy = ad({ ...door, lift_present: false });
    await publish(shown, copy);
    copy.withdrawn = true;
    const newer = ad(claims({ _id: at(now), processed_at: now - 5, ...change }));
    ads.push(newer);
    const query = 'sources=willhaben&lift=true&max_price=';
    expect(await search(query + 410000)).toEqual([]);
    expect(await search('sources=willhaben')).toEqual([]);
    delete process.env.VERCEL;
    expect(await search(query + 410000)).toEqual([]);
    expect(await search(query + total)).toEqual([String(newer._id)]);
  });

  it('keeps only the active offers and their facts when the negative publisher withdraws', async () => {
    const [shown, copy] = pair();
    Object.assign(shown, claims({}));
    Object.assign(copy, { image_url: '/photo.jpg', lift_present: false, balcony_terrace: true });
    const blank = ad(door);
    await publish(shown, copy, blank);
    expect(await search('lift=true')).toEqual([]);
    expect(await search('balcony=true&sources=willhaben')).toHaveLength(1);
    copy.withdrawn = true;
    for (const query of ['', 'sources=willhaben', 'lift=true', 'lift=true&sources=willhaben'])
      expect(await search(query)).toEqual([String(shown._id)]);
    expect(await search('sources=immo_kurier')).toEqual([]);
    expect(await search('balcony=true')).toEqual([]);
    for (const row of [shown, blank]) expect((await view(row)).row.lift_present).toBe(true);
    rescrape(blank, { price_total: 450000 });
    expect(await search('sources=willhaben')).toEqual([]);
    rescrape(blank, { price_total: 400000, purchase_description: 'Unbefristet vermietet.' });
    expect(await search('sources=willhaben')).toEqual([]);
  });

  it('uses the first lift claim in the district with and without a lift filter', async () => {
    const shown = ad({ image_url: '/photo.jpg' });
    await publish(shown);
    const db = open();
    const results = async (filters = '') => (await rankedPurchases(db,
      new URLSearchParams('district=1020&sources=willhaben' + filters))).homes;
    expect(await results()).toMatchObject([{ lift_present: null }]);
    ads.push(ad({ ...door, lift_present: true }));
    for (const filters of ['', '&lift=true']) {
      expect(await results(filters)).toMatchObject([{ _id: String(shown._id), lift_present: true }]);
    }
    expect((await view(shown, db)).row.lift_present).toBe(true);
  });

  it('keeps the flat listed without the filter when a linked copy now contradicts it', async () => {
    const [shown, copy] = pair();
    Object.assign(shown, claims({}));
    await publish(shown, copy, ...others().map(home => ({ ...home, lift_present: false })));
    expect(await search('lift=true&sources=willhaben')).toEqual([String(shown._id)]);
    // The price comparison skips homes that differ on a known lift.
    expect((await view(shown)).ranking.value.count).toBe(0);
    rescrape(copy, { lift_present: false });
    expect((await view(shown)).ranking.value.count).toBe(16);
    expect(await search('lift=true')).toEqual([]);
    expect(await search('lift=true&sources=willhaben')).toEqual([]);
    expect(await search('sources=willhaben')).toContain(String(shown._id));
    for (const row of [shown, copy]) expect((await view(row)).row.lift_present).toBeNull();
    // The flat returns once the copies agree again, also after a ranking that saw the conflict.
    await publish(shown, copy, ...others());
    rescrape(copy, { lift_present: true });
    expect(await search('lift=true&sources=willhaben')).toEqual([String(shown._id)]);
  });

  it.each([['the door', door], ['the property ID', { ...door, title: 'Neu', address: '1020 Wien', property_id: 'p' }]])(
    'drops the flat from the lift filter when a new copy linked by %s contradicts it', async (_, link) => {
      const [shown, copy] = pair();
      Object.assign(shown, claims({}));
      await publish(shown, copy, ...others());
      const added = ad({ ...link, _id: at(now), lift_present: false });
      ads.push(added, ad({ ...door, _id: at(now), title: 'Wohnung Top 100', address: 'Praterstraße 1', lift_present: false }));
      expect(await search('lift=true')).toEqual([]);
      expect(await search('lift=true&sources=willhaben')).toEqual([]);
      expect(await search('sources=willhaben')).toContain(String(shown._id));
      for (const row of [shown, copy, added]) expect((await view(row)).row.lift_present).toBeNull();
    });

  it('follows a property ID that only an unlisted duplicate states', async () => {
    const shown = ad(claims({}));
    await publish(shown, ad({ property_id: 'p', processed_at: now - 9000 }), ...others());
    ads.push(ad({ ...door, _id: at(now), title: 'Neu', address: '1020 Wien', property_id: 'p', lift_present: false }));
    expect(await search('lift=true&sources=willhaben')).toEqual([]);
    expect((await view(shown)).row.lift_present).toBeNull();
  });

  it('keeps an earlier conflict when a new copy repeats one side, and a claim when a new copy is blank or a neighbour', async () => {
    const [shown, copy] = pair();
    Object.assign(shown, claims({}));
    const neighbour = ad(claims({ title: 'Wohnung Top 8' }));
    await publish(shown, { ...copy, lift_present: false }, neighbour, ...others());
    const added = ad({ ...door, _id: at(now), lift_present: true });
    ads.push(added, ad({ ...door, _id: at(now), title: 'Neu, Top 8' }), ad({ ...door, _id: at(now), title: 'Neu, Top 9', lift_present: false }));
    for (const row of [shown, added]) expect((await view(row)).row.lift_present).toBeNull();
    expect(await search('lift=true')).toEqual([String(neighbour._id)]);
  });
});

it('shows contradictory lift claims as unknown on a copy that searches leave out', async () => {
  const [shown, copy] = pair();
  Object.assign(shown, { lift_present: false });
  Object.assign(copy, { lift_present: true, purchase_description: 'Nur für Anleger.' });
  await publish(shown, copy, ...others());
  expect((await view(shown)).row.lift_present).toBeNull();
  const { row, market } = await view(copy);
  expect(market.rows.some(home => home._id === row._id)).toBe(false);
  expect(row.lift_present).toBeNull();
});

it('shows contradictory lift claims as unknown when searches leave out every copy', async () => {
  const offers = pair();
  offers.forEach((offer, i) => Object.assign(offer, { lift_present: !i, purchase_description: 'Nur für Anleger.' }));
  await publish(...offers, ...others());
  for (const offer of offers) expect((await view(offer)).row.lift_present).toBeNull();
  // An edited text can hold the claim too.
  rescrape(offers[1], { lift_present: undefined, purchase_description: 'Nur für Anleger. Gepflegtes Haus.' });
  expect((await view(offers[0])).row.lift_present).toBe(true);
  rescrape(offers[1], { purchase_description: 'Nur für Anleger. Kein Aufzug vorhanden.' });
  for (const offer of offers) expect((await view(offer)).row.lift_present).toBeNull();
});

it('drops a flat from the lift filter when a withdrawal links it to a contradicting copy', async () => {
  const flat = { title: 'Helle Altbauwohnung mit Balkon in ruhiger Lage', area_m2: 71.5, image_url: '/photo.jpg' };
  // The unnumbered ad could match either 9 or 99 until the ad at 99 is withdrawn.
  const [shown, other, second] = [ad({ ...flat, lift_present: true }), ad({ ...flat, address: 'Taborstraße', source_enum: 'immo_kurier', lift_present: false }),
    ad({ ...flat, address: 'Taborstraße 99', source_enum: 'findmyhome' })];
  await publish(shown, other, second, ...others());
  const search = async () => (await rankedPurchases(open(), new URLSearchParams('district=1020&lift=true'))).homes.map(row => row._id);
  expect(await search()).toEqual([String(shown._id)]);
  second.withdrawn = true;
  expect(await search()).toEqual([]);
  expect((await view(shown)).row.lift_present).toBeNull();
});

it('drops a flat from the lift filter when a corrected floor links it to a contradicting copy', async () => {
  const flat = { title: 'Helle Wohnung', area_m2: 71.5, image_url: '/photo.jpg', floor: '2' };
  const [shown, other] = [ad({ ...flat, lift_present: true }), ad({ ...flat, title: 'Altbau', source_enum: 'immo_kurier', floor: '3', lift_present: false })];
  await publish(shown, other, ...others());
  const search = async () => (await rankedPurchases(open(), new URLSearchParams('district=1020&lift=true'))).homes.map(row => row._id);
  expect(await search()).toEqual([String(shown._id)]);
  other.floor = '2';
  expect(await search()).toEqual([]);
  for (const row of [shown, other]) expect((await view(row)).row.lift_present).toBeNull();
});

it('shows a changed price from either copy', async () => {
  const [shown, copy] = pair();
  await publish(shown, copy, ...others());
  rescrape(copy, { price_total: 350000 });
  expect((await expectSmall(copy)).row).toMatchObject({ price_total: 350000, headline_price: 350000 });
  const { row, market } = await expectSmall(shown);
  expect(row.price_total).toBe(400000);
  expect(market.rows.find(home => home._id === String(copy._id))).toMatchObject({ price_total: 350000 });
  // The new terms count towards the comparison without a second copy of the home.
  expect(market.rows).toHaveLength(18);
});

it('drops a withdrawn copy and its disclosures', async () => {
  const [shown, copy] = pair();
  copy.purchase_description = 'Unbefristet vermietet.';
  await publish(shown, copy, ...others());
  copy.withdrawn = true;
  const { row, market } = await expectSmall(shown);
  expect(row.possession).toBe('unknown');
  expect(market.rows.some(home => home._id === String(copy._id))).toBe(false);
});

it('shows new rooms, floor, photo and bank estimate when the terms stay the same', async () => {
  const [shown, copy] = pair();
  await publish(shown, copy, ...others());
  const changed = { rooms: 4, floor: '3', image_url: '/new.jpg', estimated_down_pct: 32 };
  rescrape(shown, changed);
  expect((await expectSmall(shown)).row).toMatchObject(changed);
});

it('keeps the ID and the merged tenancy of a copy the ranking left out', async () => {
  const [shown, other] = pair();
  const left = ad({ property_id: 'p', processed_at: now - 9000, purchase_description: 'Unbefristet vermietet.' });
  await publish(shown, other, left, ...others());
  const { row, market } = await expectSmall(left);
  expect(row).toMatchObject({ _id: String(left._id), url: left.url, possession: 'open_ended_tenancy' });
  expect(market.rows.some(home => home._id === row._id)).toBe(true);
  // The representative copy inherits the tenancy as well.
  rescrape(other, {});
  expect((await expectSmall(other)).row.possession).toBe('open_ended_tenancy');
});

it.each([['a shared property ID', { property_id: 'p', title: 'Neu inseriert', address: '1020 Wien' }], ['only the door', { title: 'Neu inseriert, Top 7' }]])(
  'finds a copy added since the ranking through %s', async (_, link) => {
    const [shown, copy] = pair();
    await publish(shown, copy, ...others());
    ads.push(ad({ _id: at(now), source_enum: 'derstandard', availability_status: 'rented_unbefristet', ...link }));
    rescrape(copy, { price_total: 390000 });
    expect((await expectSmall(shown)).row).toMatchObject({ possession: 'open_ended_tenancy', linked_terms: { length: 3 } });
  });

it('cancels a property link when a new ad names another door', async () => {
  const [shown, copy] = pair();
  copy.purchase_description = 'Unbefristet vermietet.';
  await publish(shown, copy, ...others());
  ads.push(ad({ _id: at(now), property_id: 'p', source_enum: 'derstandard', title: 'Wohnung Top 8' }));
  rescrape(copy, { price_total: 390000 });
  const { row } = await expectSmall(shown);
  expect(row.possession).toBe('unknown');
  expect(row.linked_terms).toBeUndefined();
});

it('takes the first-seen date from a withdrawn ad for the same property', async () => {
  const [shown, copy] = pair();
  await publish(shown, copy, ...others());
  ads.push(ad({ property_id: 'p', withdrawn: true, first_scraped_at: 1640995200 }));
  rescrape(copy, { price_total: 390000 });
  expect((await expectSmall(shown)).row.first_scraped_at).toBe(1640995200);
});

// The headline, street and precise size match, so the ads describe one home at two prices.
const headline = { title: 'Helle Wohnung', area_m2: 71.5 };
it.each([['another publisher', 1, 1640995200], ['two homes of one publisher', 2, now - 86400]])(
  'checks the date and tenancy of a matching headline at another price from %s', async (_, count, date) => {
    const shown = ad({ ...headline, property_id: 'p' }), copy = ad({ property_id: 'p', source_enum: 'immo_kurier', title: 'Altbau' });
    await publish(shown, copy, ...others());
    for (let i = 0; i < count; i++) ads.push(ad({ ...headline, _id: at(now), source_enum: 'derstandard',
      price_total: 420000 + i, first_scraped_at: 1640995200, availability_status: 'rented_unbefristet' }));
    rescrape(copy, { price_total: 390000 });
    const { row } = await expectSmall(shown);
    expect(row).toMatchObject({ price_total: 400000, first_scraped_at: date, linked_terms: { length: count === 1 ? 3 : 2 },
      possession: count === 1 ? 'open_ended_tenancy' : 'unknown', price_excluded: count === 1 });
  });

// One publisher omits the house number. The headline links the ads while that publisher offers one such home.
const long = { title: 'Kompakte Wohnung in ruhiger Lage nahe der U-Bahn' };
it.each([['links', 1, 'open_ended_tenancy'], ['no longer links', 2, 'unknown']])(
  '%s an ad without a house number when its publisher offers %i such homes', async (_, count, possession) => {
    const shown = ad({ ...long, property_id: 'p' }), copy = ad({ property_id: 'p', source_enum: 'immo_kurier', title: 'Altbau' });
    await publish(shown, copy, ...others());
    for (let i = 0; i < count; i++) ads.push(ad({ ...long, _id: at(now), source_enum: 'x', floor: i + 1, address: 'Taborstraße, 1020 Wien',
      availability_status: 'rented_unbefristet' }));
    rescrape(shown, { image_url: '/new.jpg' });
    expect((await expectSmall(shown)).row.possession).toBe(possession);
  });

it('finds a door whose staircase is no longer known', async () => {
  const [shown, copy] = pair();
  // Publishers can state different sizes for one door.
  const plain = ad({ property_id: 'q', area_m2: 82, source_enum: 'derstandard', availability_status: 'rented_unbefristet' });
  const stairs = ad({ property_id: 'q', area_m2: 82, source_enum: 'findmyhome', title: 'Stiege 2, Top 7' });
  await publish(shown, copy, plain, stairs, ...others());
  stairs.withdrawn = true;
  rescrape(copy, { price_total: 390000 });
  expect((await expectSmall(shown)).row.possession).toBe('open_ended_tenancy');
});

async function expectFull(row: Document) {
  reads = [];
  const result = await view(row);
  expect(reads.some(read => !read.bounded)).toBe(true);
  expect(facts(result.row)).toEqual(facts((await viewFull(row)).row));
  return result;
}

it('finds a match among homes the ranking left out', async () => {
  const [shown, copy] = pair();
  // An investor offer alone is never ranked, so the prepared rows cannot reveal its tenancy.
  const investor = ad({ title: 'Anlegerwohnung Top 9', source_enum: 'derstandard', availability_status: 'rented_unbefristet' });
  await publish(shown, copy, investor, ...others());
  rescrape(shown, { title: 'Wohnung Top 9' });
  expect((await expectSmall(shown)).row.possession).toBe('open_ended_tenancy');
});

// Project IDs belong to one publisher.
const vague = { address: '1020 Wien', parent_project_id: 5, source_enum: 'willhaben' };
it.each<[string, Document, Document, Document]>([
  ['whose door is corrected', {}, { title: 'Wohnung Top 8', area_m2: 95 }, { title: 'Wohnung Top 7' }],
  ['that joins the project', vague, { title: 'Neubau, Top 7', address: '1020 Wien', area_m2: 95, source_enum: 'willhaben' }, { parent_project_id: 5 }],
  ['whose rooms are corrected', { title: 'Helle Wohnung', floor: '2', area_m2: 71.5 },
    { title: 'Altbau', floor: '2', area_m2: 71.5, rooms: 4 }, { rooms: 3 }],
  ['whose size is corrected', { title: 'Helle Wohnung', floor: '2', area_m2: 71.5 },
    { title: 'Altbau', floor: '2', area_m2: 80 }, { purchase_area: { weighted_m2: 80, living_m2: 71.5 } }],
])('finds a ranked let ad %s', async (_, home, other, change) => {
  const shown = ad(home), copy = ad({ source_enum: 'immo_kurier', ...home });
  const found = ad({ source_enum: 'derstandard', availability_status: 'rented_unbefristet', ...other });
  await publish(shown, copy, found, ...others());
  // The time of the last scrape stays the same.
  Object.assign(found, change);
  rescrape(shown, { image_url: '/new.jpg' });
  expect((await expectSmall(shown)).row).toMatchObject({ possession: 'open_ended_tenancy', linked_terms: { length: 3 } });
});

it('reads homes without a district in full', async () => {
  const [shown, copy] = pair().map(row => Object.assign(row, { bezirk: null, address: null }));
  await publish(shown, copy, ...others());
  rescrape(copy, { purchase_description: 'Unbefristet vermietet.' });
  expect((await expectFull(shown)).row.possession).toBe('open_ended_tenancy');
});

// Two ads without a property ID or a door, linked by title, size and price.
const titled = (patch: Document = {}) => ad({ title: 'Traumwohnung am Augarten', address: '1020 Wien', area_m2: 71, ...patch });
it.each([
  ['a new', () => titled({ _id: at(now) }), () => {}],
  ['a relisted', () => titled({ withdrawn: true, processed_at: now - 9 * 86400 }), (row: Document) => rescrape(row, { withdrawn: false })],
  // None of these change processed_at.
  ['a no longer reserved', () => titled({ withdrawn: true }), (row: Document) => { row.withdrawn = false; }],
  ['a repriced', () => titled({ price_total: 410000 }), (row: Document) => { row.price_total = 400000; }],
  ['a corrected', () => titled({ rooms: 4 }), (row: Document) => { row.rooms = 3; }],
])('finds %s let ad that shares only title, size and price', async (_, make, change) => {
  const shown = titled(), copy = titled({ source_enum: 'immo_kurier' });
  const found = Object.assign(make(), { source_enum: 'derstandard', availability_status: 'rented_unbefristet' });
  const added = found._id.getTimestamp() > new Date((now - 60) * 1000);
  await publish(shown, copy, ...(added ? [] : [found]), ...others());
  if (added) ads.push(found);
  change(found);
  rescrape(shown, { image_url: '/new.jpg' });
  expect((await expectSmall(shown)).row).toMatchObject({ possession: 'open_ended_tenancy', price_excluded: true, linked_terms: { length: 3 } });
});

it('reads only linked ads after a price cut on a home without a property ID or door', async () => {
  const shown = titled(), copy = titled({ source_enum: 'immo_kurier' });
  await publish(shown, copy, ...others());
  rescrape(shown, { price_total: 385000 });
  const { row } = await expectSmall(shown);
  expect(row.price_total).toBe(385000);
  expect(row.linked_terms).toBeUndefined();
});

it('reloads the district when three rounds do not find every copy', async () => {
  const [shown, copy] = pair();
  copy.title = 'Schöne Wohnung, Top 7';
  // Each property ID covers two doors, and the second door leads to the next property ID.
  const chain = ([['p', 'q', 11], ['q', 'r', 12], ['r', 's', 13]] as const).flatMap(([from, to, top]) => [from, to].map((property_id, i) =>
    ad({ property_id, title: 'Wohnung Top ' + top, source_enum: 'x' + i, area_m2: 60 + top })));
  await publish(shown, copy, ...chain, ...others());
  rescrape(copy, { price_total: 390000 });
  await expectFull(shown);
});

it.each(['on a server', 'locally'])('works without any prepared ranking %s', async place => {
  if (place === 'locally') delete process.env.VERCEL;
  const [shown, other] = pair();
  // Without a ranking the market is read live. It leaves out this older copy from the same source.
  const left = ad({ property_id: 'p', processed_at: now - 9000, purchase_description: 'Unbefristet vermietet.' });
  ads = [shown, other, left, ...others()];
  expect((await view(left)).row).toMatchObject({ _id: String(left._id), possession: 'open_ended_tenancy', linked_terms: { length: 3 } });
});

it('fails rather than show earlier terms when a read fails', async () => {
  const [shown, copy] = pair();
  await publish(shown, copy, ...others());
  const db = open();
  await view(shown, db);
  rescrape(shown, { price_total: 390000 });
  failReads = true;
  await expect(view(shown, db)).rejects.toThrow('Database unavailable');
});

function freeze(value: unknown) {
  if (value && typeof value === 'object') Object.values(Object.freeze(value)).forEach(freeze);
}

it('never changes the shared prepared market', async () => {
  const [shown, copy] = pair();
  await publish(shown, copy, ...others());
  const db = open();
  const market = async () => (await preparedMarkets(db, ['1020'], async () => { throw new Error('Not prepared'); }))[0];
  const before = await market();
  const text = JSON.stringify(before);
  freeze(before);
  rescrape(copy, { price_total: 300000, purchase_description: 'Unbefristet vermietet.' });
  reads = [];
  const result = await view(shown, db);
  expect(small()).toBe(true);
  expect(result.market).not.toBe(before);
  expect(await market()).toBe(before);
  expect(JSON.stringify(before)).toBe(text);
});

// Any ad can start or stop matching any other, with or without a newer processed_at.
it('shows the same facts as a full reload across many generated districts', async () => {
  let seed = 20261227;
  const random = () => (seed = seed * 48271 % 2147483647) / 2147483647;
  const pick = <T>(list: T[]) => list[Math.floor(random() * list.length)];
  const chance = (share: number) => random() < share;
  let unique = 0, quick = 0, compared = 0;
  const terms = () => pick<Document>([{}, {}, { availability_status: 'rented_unbefristet' }, { availability_status: 'vacant' },
    { purchase_description: 'Derzeit vermietet bis 31.12.2028' }, { leasehold: true }, { purchase_description: 'Kein Hauptwohnsitz erlaubt' },
    { maklerprovision_pct: 3 }, { is_provisionsfrei: true }]);
  const place = () => ({ title: pick(['Wohnung Top 1', 'Stiege 1, Top 1', 'Stiege 2, Top 1', 'Wohnung Top 2', 'Helle Wohnung', 'Altbau', 'Großzügige Altbauwohnung mit Balkon in ruhiger Lage']),
    address: pick(['Taborstraße 9', 'Taborstraße 9', 'Taborstraße 10', '1020 Wien']) });
  const generated = (patch: Document = {}) => ad({ ...place(), ...terms(), source_enum: pick(['willhaben', 'immo_kurier', 'derstandard', 'x']),
    ...(chance(.6) && { property_id: pick(['p', 'q', 'r']) }), price_total: pick([300000, 300000, 400000, 405000]), area_m2: pick([60, 71.5]), rooms: pick([2, 3]),
    ...(chance(.6) && { floor: pick(['1', '2']) }), ...(chance(.3) && { lift_present: chance(.5) }), ...(chance(.3) && { betriebskosten: 200 }),
    ...(chance(.1) && { price_total: null, price_on_request: true }), ...(chance(.1) && { title: 'Anlegerwohnung Top 1' }),
    processed_at: now - 7200 - Math.floor(random() * 9000), first_scraped_at: now - 86400 - Math.floor(random() * 1e6),
    withdrawn: chance(.08), ...patch });
  for (let run = 0; run < 1000; run++) {
    const rows = Array.from({ length: 4 + Math.floor(random() * 10) }, () => generated());
    await publish(...rows, ...others().slice(0, 3));
    const opened = pick(rows);
    for (let i = 1 + Math.floor(random() * 4); i--;) {
      const row = pick(rows);
      const fresh = chance(.5) ? { processed_at: now - 60 - Math.floor(random() * 60) } : {};
      pick([
        () => Object.assign(row, fresh, terms()),
        () => Object.assign(row, fresh, { price_total: 310000 + ++unique, price_on_request: false }),
        () => Object.assign(row, fresh, { rooms: 5, floor: String(100 + ++unique), area_m2: 60 + ++unique / 1000, image_url: '/' + unique, estimated_down_pct: 32 }),
        () => Object.assign(row, fresh, { property_id: pick(['p', 'q', 'r', undefined]) }),
        () => Object.assign(row, fresh, { price_total: pick([300000, 400000]), rooms: pick([2, 3]), floor: pick(['1', '2', undefined]) }),
        () => { row.withdrawn = !row.withdrawn; },
        () => Object.assign(row, fresh, place()),
        () => Object.assign(opened, fresh, place()),
        () => { ads.push(generated({ _id: at(now), ...fresh })); },
        () => { ads.push(generated({ _id: at(now), ...fresh })); },
      ])();
    }
    if (chance(.5)) rescrape(opened, { image_url: '/again.jpg' });
    if (opened.withdrawn) continue;
    reads = [];
    const result = await view(opened);
    if (!reads.some(read => read.comparison || !read.bounded)) continue;
    if (small()) quick++;
    const full = await viewFull(opened);
    compared++;
    try { expect(facts(result.row)).toEqual(facts(full.row)); }
    catch (error) { throw new Error(`District ${run}: ${JSON.stringify(ads.slice(0, 40), null, 1)}\nOpened ${opened._id}\n${error}`); }
  }
  // Most cases must exercise the small reload, or the comparison proves nothing.
  expect(compared).toBeGreaterThan(200);
  expect(quick / compared).toBeGreaterThan(.6);
}, 60_000);
