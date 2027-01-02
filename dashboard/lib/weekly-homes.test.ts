import type { Db, Document } from 'mongodb';
import { hash } from './mcp/access';
import { rankedPurchases } from './ranked-purchases';
import { queueWeeklyMails } from './weekly-homes';

jest.mock('./ranked-purchases', () => ({ rankedPurchases: jest.fn(), cityCheck: () => mockCheck }));
const mockCheck = jest.fn();

const ranked = rankedPurchases as jest.Mock;
const thursday = new Date('2026-12-31T06:00:00Z');
const week = (n: number) => new Date(+thursday + n * 7 * 86400000);
const flat = (n: number, extra = {}) => ({ _id: 'flat' + n, home: 'home/' + n, title: 'Flat ' + n, bezirk: '1050', price_total: 400000 + n * 1000,
  package_eur: 400000 + n * 1000, area_m2: 80, rooms: 3, image_url: 'https://fixture.invalid/' + n + '.jpg', unit_count: 1, ...extra });

// One account, with the same conditions on the write as MongoDB applies.
function database(account: Document = {}, searches: Document[] = [], listings: Document[] = [], houses: Document[] = []) {
  const row: Document = { _id: 'acct_1', name: 'Anna', email: 'buyer@example.invalid', weekly: { start: new Date('2026-12-01') }, ...account };
  const find = jest.fn(async function* (query: Document) {
    if (row.weekly.day !== query['weekly.day'].$ne) yield structuredClone(row);
  });
  const web_accounts = { find, async updateOne(query: Document, { $set, $addToSet }: Document) {
    if (row.weekly.day === query['weekly.day'].$ne) return { modifiedCount: 0 };
    Object.assign(row.weekly, { day: $set['weekly.day'], mail: $set['weekly.mail'],
      sent: [...(row.weekly.sent ?? []), ...$addToSet['weekly.sent'].$each] });
    return { modifiedCount: 1 };
  } };
  const saved_searches = { find: () => ({ sort: () => ({ toArray: async () => searches }) }) };
  const found = { find: () => ({ toArray: async () => listings }) };
  const vienna_houses = { find: ({ processed_at }: Document) => ({ toArray: async () => processed_at.$gte ? houses : [] }) };
  const db = { collection: (name: string) => ({ web_accounts, saved_searches, listings: found, vienna_houses })[name] } as unknown as Db;
  const send = async (now: Date) => {
    return await queueWeeklyMails(db, now) ? row.weekly.mail : null;
  };
  return { db, send, find };
}

const search = (name: string, params: Document = { type: 'apartment' }, extra = {}) => ({ name, params, ...extra });
const homes = (mail: Document) => [...new Set((mail.text.match(/listings\/\w+/g) ?? []) as string[])].map(link => link.slice(9));

beforeEach(() => ranked.mockReset().mockResolvedValue({ rows: [1, 2, 3, 4, 5, 6, 7].map(n => flat(n)) }));

test('one email goes out on Thursday from 07:00 in Vienna, with three homes that were not sent before', async () => {
  const { db, send, find } = database({}, [search('Family flat')]);
  for (const early of ['2026-12-30T12:00:00Z', '2026-12-31T05:59:59Z', '2027-01-01T12:00:00Z']) expect(await send(new Date(early))).toBeNull();
  const mail = (await send(thursday))!;
  expect(mail).toMatchObject({ to: 'buyer@example.invalid', subject: '3 homes for you this week, from €401,000', status: 'pending', due: thursday });
  expect(homes(mail)).toEqual(['flat1', 'flat2', 'flat3']);
  expect(ranked.mock.lastCall![3]).toEqual({ cityCheck: mockCheck });
  expect(await queueWeeklyMails(db, new Date(+thursday + 4 * 3600000))).toBe(0);
  expect(homes((await send(week(1)))!)).toEqual(['flat4', 'flat5', 'flat6']);
  const last = (await send(week(2)))!;
  expect(last.subject).toBe('A home for you this week, €407,000');
  expect(await send(week(3))).toBeNull();
  // Its consent covers marks in the results only.
  expect((find.mock.calls[0] as unknown[])[1]).toMatchObject({ projection: { recent: 0 } });
});

test('searches take turns, and homes from other emails or with an unclear price are left out', async () => {
  const lists: Record<string, Document[]> = {
    1050: [flat(1), flat(2, { price_warning: 'low' }), flat(3, { package_eur: null }), flat(4), flat(5, { building: 'b' }), flat(6)],
    1060: [flat(1), flat(7), flat(8)],
  };
  ranked.mockImplementation(async (_, params: URLSearchParams) => ({ rows: lists[params.get('district')!] }));
  const { send } = database({ watching: [{ id: 'flat8' }] }, [
    search('Margareten', { type: 'apartment', district: '1050' }, { sale: { sent: [hash('home/4')] } }),
    search('Mariahilf', { type: 'apartment', district: '1060' })]);
  const mail = (await send(thursday))!;
  expect(mail.text.match(/MARGARETEN|MARIAHILF|flat\d/g)).toEqual(['MARGARETEN', 'flat1', 'flat5', 'MARIAHILF', 'flat7']);
  // Another flat in a building that was already in the email is no new home.
  lists[1050] = [flat(9, { building: 'b' })];
  expect(await send(week(1))).toBeNull();
});

test('without a saved search, watched homes and then preferred areas decide', async () => {
  const id = 'a'.repeat(24);
  const ranking = { districts: { 1050: 15 } };
  await database({ watching: [{ id }], ranking }, [], [{ bezirk: '1050', price_total: 400000, area_m2: 80 }, { bezirk: '1070', price_total: 300000, area_m2: 60 }]).send(thursday);
  expect(Object.fromEntries(ranked.mock.lastCall![1])).toMatchObject({ district: '1050,1070', max_price: '440000', min_area: '54' });
  expect(ranked.mock.lastCall![2]).toEqual(ranking);
  ranked.mockResolvedValue({ rows: [[1, 8], [2, 15], [3, null]].map(([n, preference]) => flat(n!, { ranking: { preference } })) });
  const mail = (await database({ ranking }).send(thursday))!;
  expect(mail.text).toContain('IN THE AREAS YOU PREFER');
  expect(homes(mail)).toEqual(['flat2']);
  ranked.mockClear();
  expect(await database().send(thursday)).toBeNull();
  expect(ranked).not.toHaveBeenCalled();
});

test('a search for flats and houses can send a house, and an unreadable photo address costs only the photo', async () => {
  ranked.mockResolvedValue({ rows: [flat(1, { image_url: 'https://[bad/photo.jpg' })] });
  const house = { _id: 'https://fixture.invalid/house', source: 'wohnnet', title: 'Garden house', postcode: '1220', price_total: 600000, area_m2: 140, rooms: 5 };
  const mail = (await database({}, [search('Either', { min_rooms: '3' })], [], [house]).send(thursday))!;
  expect(mail.text.match(/listings\/flat1|https:\/\/fixture.invalid\/house/g)).toEqual(['listings/flat1', house._id]);
  expect(mail.html).not.toContain('<img');
  expect((await database({}, [search('Flats only')], [], [house]).send(thursday))!.text).not.toContain('Garden house');
});

test('the email leaves out private settings and escapes text from ads and names', async () => {
  ranked.mockResolvedValue({ rows: [flat(1, { title: '<img src=x onerror="a()">', price_vs_avg_pct: -5 })] });
  const mail = (await database({ name: '<b>Anna' }, [search('Near work & school',
    { type: 'apartment', district: '1050', max_equity: '98765', dest_name: 'Secret office', dest_lat: '48.2', dest_lon: '16.3', max_commute: '25' })]).send(thursday))!;
  for (const body of [mail.html, mail.text]) {
    expect(body).not.toMatch(/98765|Secret|48\.2/);
    expect(body).toContain('This link leaves out your private cash, loan or travel settings');
    expect(body).toContain('5% below district median');
    expect(body).toContain(mail.unsubscribe);
  }
  expect(mail.html).not.toMatch(/<img src=x|<b>Anna/);
  expect(mail.html).toContain('Near work &#38; school');
});
