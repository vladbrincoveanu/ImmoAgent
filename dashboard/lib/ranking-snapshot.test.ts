import { afterEach, beforeEach, expect, it, jest } from '@jest/globals';
import type { Db, Document } from 'mongodb';
import { districts, preparedMarkets, publishMarkets, type Market } from './ranking-snapshot';
import { BUYER_VERSION as pointer } from './dashboard-snapshot';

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
  (await preparedMarkets(db, names, live)).map(m => m.rows[0]._id as string);
// Holds the reads of one payload. `started` resolves at the first of them.
function hold(suffix: string) {
  let release = () => {}, fail = () => {}, start = () => {};
  const started = new Promise<void>(resolve => { start = resolve; });
  const held = new Promise<void>((resolve, reject) => {
    release = resolve;
    fail = () => reject(new Error('unreadable'));
  });
  onRead = id => { if (id.endsWith(suffix)) { start(); return held; } };
  return { started, release, fail };
}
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
  expect(reads).toEqual([pointer, pointer, one('1020')]);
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
  const { started, release } = hold(one('1030'));
  const slow = read(db, '1020', '1030');
  await started;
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

it('tries a failed read again', async () => {
  const one = await publish('one');
  const db = server();
  let failures = 1;
  onRead = id => { if (id === one('1020') && failures-- > 0) throw new Error('timed out'); };
  expect(await read(db, '1020')).toEqual(['one/1020']);
  expect(reads.filter(id => id === one('1020'))).toHaveLength(2);
  expect(live).not.toHaveBeenCalled();
});

it('fails without a live calculation when the pointer cannot be read on a new server', async () => {
  await publish('one');
  onRead = () => { throw new Error('offline'); };
  await expect(read(server(), '1020')).rejects.toThrow('offline');
  expect(live).not.toHaveBeenCalled();
});

it('keeps a complete ranking until a citywide call has all of a newer one', async () => {
  const db = server();
  await publish('one');
  await read(db, ...districts);
  await publish('two');
  expect(await read(db, '1020')).toEqual(['two/1020']);
  onRead = () => { throw new Error('offline'); };
  reads = [];
  // Not back to the first ranking for 1020, but it still answers for a district that the second has not loaded.
  expect(await read(db, '1020')).toEqual(['two/1020']);
  expect(await read(db, '1030')).toEqual(['one/1030']);
  expect(await read(db, ...districts)).toEqual(districts.map(name => 'one/' + name));
  expect(reads).toEqual([pointer, pointer, pointer]);
  onRead = () => {};
  expect(await read(db, ...districts)).toEqual(districts.map(name => 'two/' + name));
  expect(live).not.toHaveBeenCalled();
});

it('releases the older ranking once every district was read one by one', async () => {
  const db = server();
  await publish('one');
  await read(db, ...districts);
  const two = await publish('two');
  for (const name of districts) await read(db, name);
  await read(db, '1020');
  expect(reads.filter(id => id !== pointer).sort()).toEqual(districts.map(two).sort());
  onRead = () => { throw new Error('offline'); };
  expect(await read(db, ...districts)).toEqual(districts.map(name => 'two/' + name));
});
