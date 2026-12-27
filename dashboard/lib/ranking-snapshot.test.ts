import { afterEach, beforeEach, expect, it, jest } from '@jest/globals';
import type { Db, Document } from 'mongodb';
import { districts, preparedMarkets, publishMarkets, type Market } from './ranking-snapshot';

const pointer = 'buyer-v2';
let stored: Map<string, Document>;
let reads: string[];
let onRead: (id: string) => unknown;

// Each server has its own Db object, and so its own memory.
function server() {
  return { collection: () => ({
    async findOne({ _id }: { _id: string }) {
      reads.push(_id);
      await onRead(_id);
      return stored.get(_id) ?? null;
    },
    async insertOne(doc: Document) { stored.set(doc._id, doc); },
    async replaceOne({ _id }: Document, doc: Document) { stored.set(_id, doc); },
    async createIndex() {}, async updateMany() {},
  }) } as unknown as Db;
}
const market = (run: string, district: string) => ({ rows: [{ _id: run + '/' + district }], prices: {} }) as Market;
const live = jest.fn(async (_db: Db, district: string) => market('live', district));
const read = async (db: Db, ...names: string[]) =>
  (await preparedMarkets(db, names, live)).map(m => m.rows[0]._id);
async function publish(run: string) {
  await publishMarkets(server(), async (_db, district) => market(run, district));
  const { generation } = stored.get(pointer)!;
  reads = [];
  return (district: string) => generation + '/' + district;
}

beforeEach(() => {
  process.env.VERCEL = '1';
  stored = new Map();
  reads = [];
  onRead = () => {};
  live.mockClear();
  jest.spyOn(console, 'info').mockImplementation(() => {});
  jest.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => {
  delete process.env.VERCEL;
  jest.restoreAllMocks();
});

it('reads the pointer and one district for a listing, and only the pointer once warm', async () => {
  const one = await publish('one');
  const db = server();
  expect(await read(db, '1020')).toEqual(['one/1020']);
  expect(reads).toEqual([pointer, one('1020')]);
  expect(await read(db, '1020')).toEqual(['one/1020']);
  expect(reads).toEqual([pointer, one('1020'), pointer]);
});

it('shares one load between parallel requests', async () => {
  const one = await publish('one');
  const db = server();
  expect(await Promise.all([read(db, '1020'), read(db, '1020')])).toEqual([['one/1020'], ['one/1020']]);
  expect(reads).toEqual([pointer, one('1020')]);
});

it('reads each district once for a citywide call, and only the missing ones on a warm server', async () => {
  const one = await publish('one');
  const db = server();
  await read(db, '1020');
  expect(await read(db, ...districts)).toEqual(districts.map(name => 'one/' + name));
  expect(reads.filter(id => id !== pointer).sort()).toEqual(districts.map(one).sort());
});

it('finishes on the ranking it started with when another is published meanwhile', async () => {
  const one = await publish('one');
  const db = server();
  let release = () => {};
  const held = new Promise<void>(resolve => { release = resolve; });
  onRead = id => id === one('1030') ? held : undefined;
  const slow = read(db, '1020', '1030');
  while (!reads.includes(one('1030'))) await new Promise(setImmediate);
  const two = await publish('two');
  expect(await read(db, '1020')).toEqual(['two/1020']);
  release();
  expect(await slow).toEqual(['one/1020', 'one/1030']);
  // The slow call must not push the newer ranking out of memory.
  reads = [];
  expect(await read(db, '1020', '1030')).toEqual(['two/1020', 'two/1030']);
  expect(reads).toEqual([pointer, two('1030')]);
});

it('uses the previous ranking for the whole call if one payload of the latest is missing', async () => {
  await publish('one');
  const two = await publish('two');
  stored.delete(two('1030'));
  const db = server();
  expect(await read(db, '1020', '1030')).toEqual(['one/1020', 'one/1030']);
  expect(await read(db, '1020')).toEqual(['two/1020']);
  expect(live).not.toHaveBeenCalled();
});

it('keeps the last complete data in memory if neither stored ranking can be read', async () => {
  await publish('one');
  const db = server();
  await read(db, '1020', '1030');
  await publish('two');
  await publish('three');
  onRead = id => { if (id.endsWith('/1030')) throw new Error('unreadable'); };
  expect(await read(db, '1020', '1030')).toEqual(['one/1020', 'one/1030']);
  onRead = () => { throw new Error('offline'); };
  expect(await read(db, '1020', '1030')).toEqual(['one/1020', 'one/1030']);
  expect(live).not.toHaveBeenCalled();
});

it('drops a superseded district from memory once its replacement has loaded', async () => {
  const one = await publish('one');
  const db = server();
  await read(db, '1020', '1030');
  const two = await publish('two');
  await read(db, '1020');
  // Return to the first ranking to see which of its districts are still held.
  stored.set(pointer, { generation: one('').slice(0, -1), previous: two('').slice(0, -1) });
  reads = [];
  expect(await read(db, '1020', '1030')).toEqual(['one/1020', 'one/1030']);
  expect(reads).toEqual([pointer, one('1020')]);
});

it('tries a failed read again on the next call', async () => {
  const one = await publish('one');
  const db = server();
  let failures = 1;
  onRead = id => { if (id === one('1020') && failures-- > 0) throw new Error('timed out'); };
  live.mockRejectedValueOnce(new Error('also down'));
  await expect(read(db, '1020')).rejects.toThrow('also down');
  expect(await read(db, '1020')).toEqual(['one/1020']);
  expect(reads).toEqual([pointer, one('1020'), pointer, one('1020')]);
});

it('fails without a live calculation when the pointer cannot be read on a new server', async () => {
  await publish('one');
  onRead = () => { throw new Error('offline'); };
  await expect(read(server(), '1020')).rejects.toThrow('offline');
  expect(live).not.toHaveBeenCalled();
});

it('calculates only the requested districts when no ranking exists, until one is published', async () => {
  const db = server();
  expect(await read(db, '1020')).toEqual(['live/1020']);
  expect(await read(db, '1020')).toEqual(['live/1020']);
  expect(live.mock.calls.map(call => call[1])).toEqual(['1020']);
  await publish('one');
  expect(await read(db, '1020')).toEqual(['one/1020']);
});
