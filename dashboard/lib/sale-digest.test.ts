import type { Db } from 'mongodb';
import { queueDigests } from './sale-digest';
import { rankedPurchases } from './ranked-purchases';

jest.mock('./ranked-purchases', () => ({
  rankedPurchases: jest.fn(),
  groupBuildings: (rows: object[]) => rows.map(row => ({ ...row, unit_count: 1 })),
}));

const home = (id: string) => ({ _id: id, home: 'home/' + id, bezirk: '1100', price_total: 300000, lowest_owner_price: 300000 });

// One saved search, with the same conditions on the write as MongoDB applies.
function database() {
  const row = { _id: 'search', name: 'Buy', params: 'type=apartment',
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
  return { db: { collection: () => saved } as unknown as Db, sale: row.sale, saved };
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
