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

it('keeps the last complete data in memory if neither stored ranking can be read', async () => {
  await publish('one');
  const db = server();
  await read(db, '1020', '1030');
  await publish('two');
  await publish('three');
  onRead = id => { if (id.endsWith('/1030')) throw new Error('unreadable'); };
  expect(await read(db, '1020', '1030')).toEqual(['one/1020', 'one/1030']);
  onRead = () => { throw new Error('offline'); };
  reads = [];
  expect(await read(db, '1020', '1030')).toEqual(['one/1020', 'one/1030']);
  expect(reads).toEqual([pointer]);
  expect(live).not.toHaveBeenCalled();
});

it('drops a superseded district from memory once its replacement has loaded', async () => {
  const one = await publish('one');
  const db = server();
  await read(db, '1020', '1030');
  const two = await publish('two');
  await read(db, '1020');
  await read(db, '1030');
  // Return to the first ranking to see that nothing of it is still held.
  stored.set(pointer, { generation: one('').slice(0, -1), previous: two('').slice(0, -1) });
  reads = [];
  expect(await read(db, '1020', '1030')).toEqual(['one/1020', 'one/1030']);
  expect(reads).toEqual([pointer, one('1020'), one('1030')]);
});

const unreadable = (id: string) => { if (id !== pointer) throw new Error('unreadable'); };

it('keeps a complete ranking while newer ones hold only some districts', async () => {
  await publish('one');
  const db = server();
  await read(db, ...districts);
  await publish('two');
  await read(db, '1020');
  onRead = unreadable;
  expect(await read(db, ...districts)).toEqual(districts.map(name => 'one/' + name));
  onRead = () => {};
  await publish('three');
  await read(db, '1030');
  await publish('four');
  await read(db, '1020');
  onRead = unreadable;
  expect(await read(db, ...districts)).toEqual(districts.map(name => 'one/' + name));
  expect(live).not.toHaveBeenCalled();
});

it('holds at most the newest copy of each district and one fuller ranking', async () => {
  const db = server();
  for (const [run, ...names] of [['one', '1020', '1030', '1040'], ['two', '1020', '1030'], ['three', '1020'], ['four', '1020']]) {
    await publish(run);
    await read(db, ...names);
  }
  onRead = unreadable;
  expect(await read(db, '1020')).toEqual(['four/1020']);
  expect(await read(db, '1030')).toEqual(['two/1030']);
  // The copy of 1020 in the second ranking is gone, so the pair comes from the fuller first one.
  expect(await read(db, '1020', '1030')).toEqual(['one/1020', 'one/1030']);
});

it('keeps a fallback that is still loading while other calls finish', async () => {
  const one = await publish('one');
  const db = server();
  const two = await publish('two');
  stored.delete(two('1040'));
  const { started, release } = hold(one('1030'));
  const all = read(db, '1020', '1030', '1040');
  await started;
  expect(await read(db, '1020')).toEqual(['two/1020']);
  release();
  expect(await all).toEqual(['one/1020', 'one/1030', 'one/1040']);
  reads = [];
  await read(db, '1020', '1030', '1040');
  expect(reads).toEqual([pointer, two('1040')]);
});

it('uses the newest ranking in memory that has every requested district', async () => {
  const one = await publish('one');
  const db = server();
  await read(db, '1020', '1030');
  await publish('two');
  await read(db, '1030');
  // Falling back to the first ranking must not make it the newest.
  onRead = id => { if (id.endsWith('/1020')) throw new Error('unreadable'); };
  expect(await read(db, '1020')).toEqual(['one/1020']);
  onRead = () => { throw new Error('offline'); };
  reads = [];
  expect(await read(db, '1030')).toEqual(['two/1030']);
  expect(await read(db, '1020', '1030')).toEqual(['one/1020', 'one/1030']);
  expect(reads).not.toContain(one('1020'));
});

it('never answers from a ranking in memory that lacks a requested district', async () => {
  await publish('one');
  const db = server();
  await read(db, '1020');
  await publish('two');
  await publish('three');
  onRead = unreadable;
  expect(await read(db, '1020', '1030')).toEqual(['live/1020', 'live/1030']);
});

it('keeps the previous ranking after falling back to it', async () => {
  await publish('one');
  const db = server();
  const two = await publish('two');
  stored.delete(two('1030'));
  await read(db, '1020', '1030');
  reads = [];
  expect(await read(db, '1020', '1030')).toEqual(['one/1020', 'one/1030']);
  expect(reads).toEqual([pointer, two('1030')]);
});

it('does not drop a copy that a parallel call still needs', async () => {
  await publish('one');
  const db = server();
  await read(db, '1020', '1030');
  await publish('two');
  await publish('three');
  const { started, fail } = hold('/1030');
  const both = read(db, '1020', '1030');
  await started;
  expect(await read(db, '1020')).toEqual(['three/1020']);
  fail();
  expect(await both).toEqual(['one/1020', 'one/1030']);
  expect(live).not.toHaveBeenCalled();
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
