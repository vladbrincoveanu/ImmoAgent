import type { Db, Document } from 'mongodb';
import { filtersFromParams } from './filters';
import { queueDigests } from './sale-digest';
import { rankedPurchases } from './ranked-purchases';
import { site } from './site';

jest.mock('./ranked-purchases', () => ({
  rankedPurchases: jest.fn(),
  groupBuildings: (rows: object[]) => rows.map(row => ({ ...row, unit_count: 1 })),
}));

const home = (id: string) => ({ _id: id, home: 'home/' + id, bezirk: '1100', price_total: 300000, lowest_owner_price: 300000 });

// One saved search, with the same conditions on the write as MongoDB applies.
function database(params: string | Record<string, string> = 'type=apartment', houses: Document[] = []) {
  const row = { _id: 'search', user_id: 'account-secret', name: 'Buy', params,
    sale: { start: new Date('2026-01-01'), email: 'buyer@example.invalid' } as Record<string, any> };
  const saved = {
    updateMany: jest.fn(),
    async *find(query: any) { if (row.sale.day !== query['sale.day'].$ne) yield structuredClone(row); },
    async updateOne(query: any, update: any) {
      if (row.sale.day === query['sale.day'].$ne || row.sale.mail) return { modifiedCount: 0 };
      row.sale.mail = update.$set['sale.mail'];
      row.sale.day = update.$set['sale.day'];
      row.sale.sent = [...(row.sale.sent ?? []), ...update.$addToSet['sale.sent'].$each];
      return { modifiedCount: 1 };
    },
  };
  const homes = { find: ({ processed_at }: Document) => ({ toArray: async () => processed_at.$gte ? houses : [] }) };
  return { db: { collection: (name: string) => name === 'vienna_houses' ? homes : saved } as unknown as Db, sale: row.sale, saved };
}

const found = (...ids: string[]) => (rankedPurchases as jest.Mock).mockResolvedValue({ homes: ids.map(home) });
const links = (text: string) => text.match(/listings\/\w+/g);

test.each([
  ['winter', '2026-12-28T05:59:59Z', '2026-12-28T06:00:00Z'],
  ['summer', '2026-07-01T04:59:59Z', '2026-07-01T05:00:00Z'],
  ['the day summer time starts', '2026-03-29T04:59:59Z', '2026-03-29T05:00:00Z'],
  ['the day winter time starts', '2026-10-25T05:59:59Z', '2026-10-25T06:00:00Z'],
])('sale alerts start at 07:00 in Vienna, %s', async (_, before, after) => {
  const { db, sale, saved } = database();
  found('a');
  expect(await queueDigests(db, new Date(before))).toBe(0);
  expect(sale.mail).toBeUndefined();
  expect(sale.day).toBeUndefined();
  expect(saved.updateMany).toHaveBeenCalledTimes(1); // Expired requests are still removed.
  expect(await queueDigests(db, new Date(after))).toBe(1);
  expect(sale.mail.due).toEqual(new Date(after));
});

test('several runs in one night lead to one mail with every home, and no home is sent twice', async () => {
  const { db, sale } = database();
  const run = (time: string, ...ids: string[]) => { found(...ids); return queueDigests(db, new Date(time)); };
  // 23:50 belongs to the day before.
  expect(await run('2026-12-27T22:50:00Z', 'a')).toBe(1);
  expect(links(sale.mail.text)).toEqual(['listings/a']);
  delete sale.mail; // Delivered.

  expect(await run('2026-12-28T00:50:00Z', 'a', 'b')).toBe(0);
  expect(await run('2026-12-28T04:50:00Z', 'a', 'b', 'c')).toBe(0);
  expect(await run('2026-12-28T06:50:00Z', 'a', 'b', 'c')).toBe(1);
  expect(links(sale.mail.text)).toEqual(['listings/b', 'listings/c']);
  delete sale.mail;

  // One mail a day. A home found later waits for the next morning.
  expect(await run('2026-12-28T08:50:00Z', 'a', 'b', 'c', 'd')).toBe(0);
  expect(await run('2026-12-29T06:50:00Z', 'a', 'b', 'c', 'd')).toBe(1);
  expect(links(sale.mail.text)).toEqual(['listings/d']);
});

const now = new Date('2026-12-28T10:00:00Z');
const seen = +now / 1000 - 60;
const house = { _id: 'https://fixture.invalid/house', source: 'wohnnet', title: 'House', postcode: '1220',
  price_total: 600000, area_m2: 140, rooms: 5, processed_at: seen, first_scraped_at: seen };
const privateFilters = { max_equity: '98765', ltv: '83', fees_pct: '7', rate: '3.9', dest_name: 'Secret office',
  dest_lat: '48.2011', dest_lon: '16.3622', max_commute: '25', include_unknown_walk: 'true' };

/** Queues one digest and reads its search link. */
async function digest(params: Record<string, string>, houses: Document[] = []) {
  const { db, sale } = database(params, houses);
  expect(await queueDigests(db, now)).toBe(1);
  const text: string = sale.mail.text;
  const found = [...text.matchAll(/^Open this search\n(\S+)$/gm)];
  expect(found).toHaveLength(1);
  const url = new URL(found[0][1]);
  expect(url.origin + url.pathname).toBe(site + '/dashboard');
  return { text, search: url.searchParams, params: Object.fromEntries(url.searchParams) };
}

test('a digest links back to its apartment search without private details', async () => {
  found('a');
  const filters = { type: 'apartment', district: '1020,1030', max_price: '450000', min_rooms: '3', lift: 'true', max_ubahn_walk: '10' };
  const { text, search, params } = await digest({ ...filters, ...privateFilters, email: 'buyer@example.invalid',
    user_id: 'account-secret', token: 'token-secret', focus: 'focus-secret', utm_source: 'extra-secret' });
  expect(params).toEqual(filters);
  expect(filtersFromParams(search)).toMatchObject({ homeType: 'apartment', district: '1020,1030',
    maxPrice: '450000', minRooms: '3', lift: true, maxUbahn: '10', maxEquity: '', destName: '', maxCommute: '' });
  expect(text).toContain('This link leaves out your private cash, loan or travel settings');
  expect(text).toContain(site + '/dashboard/listings/a');
  expect(text).toMatch(/\/sale-alert#unsubscribe\/[\w-]{43}$/);
  // Matching still applies the private limits.
  expect(Object.fromEntries((rankedPurchases as jest.Mock).mock.lastCall[1])).toMatchObject(privateFilters);
});

test('text saved inside a filter value never reaches the link', async () => {
  found('a');
  const text = 'buyer@example.invalid';
  const { params, text: mail } = await digest({ type: 'apartment', district: '2,' + text + ',1030', min_score: '40' + text, max_price: text,
    min_rooms: text, min_area: '70', min_year: text, below_avg_pct: text, min_floor: text, condition: text, max_ubahn_walk: text,
    sources: 'willhaben,' + text, min_energy_class: text, sort: text, profile: text });
  expect(params).toEqual({ type: 'apartment', district: '1020,1030', min_score: '40', min_area: '70', sources: 'willhaben' });
  expect(mail).not.toContain('This link leaves out');
});

test('a house digest keeps its home type and mentions no omission', async () => {
  const filters = { type: 'house', district: '1220', max_price: '700000' };
  // House matching ignores a score with text in it. A plain 40 would hide every house.
  const { params, text } = await digest({ ...filters, min_score: '40synthetic' }, [house]);
  expect(params).toEqual(filters);
  expect(text).toContain(house._id);
  expect(text).not.toContain('This link leaves out');
});

test.each([
  ['zero apartment limits', { type: 'apartment', max_price: '0', below_avg_pct: '0' }, { type: 'apartment' }],
  ['a zero discount that kept houses out', { below_avg_pct: '0' }, { type: 'apartment' }],
  ['a score that houses ignore', { min_score: '40synthetic' }, {}],
  ['a score when a lift requirement already excludes houses', { lift: 'true', min_score: '40synthetic' }, { lift: 'true', min_score: '40' }],
  ['a score that only houses read', { min_score: '0x40' }, { type: 'apartment' }],
  ['a score that houses cannot meet', { min_score: '40' }, { min_score: '40' }],
])('the link reads %s as matching did', async (_, saved, linked) => {
  found('a');
  expect((await digest(saved as Record<string, string>)).params).toEqual(linked);
});

test('a travel limit without a destination name is still reported as left out', async () => {
  found('a');
  const { dest_lat, dest_lon, max_commute } = privateFilters;
  const { text, params } = await digest({ dest_lat, dest_lon, max_commute });
  expect(params).toEqual({});
  expect(text).toContain('This link leaves out');
});

test('no matches queue nothing', async () => {
  found();
  const { db, sale } = database();
  expect(await queueDigests(db, now)).toBe(0);
  expect(sale.mail).toBeUndefined();
});
