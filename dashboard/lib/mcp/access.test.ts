import type { Db } from 'mongodb';
import { adminAllowed, authorize } from './access';
import { limited } from './demand';

const original = process.env;
afterEach(() => { process.env = original; });

test('the demand inbox requires the complete admin bearer credential', () => {
  const allows = (authorization: string) => adminAllowed(new Request('https://example.test', {
    headers: { authorization },
  }));
  process.env = { ...original, ADMIN_PASSWORD: 'local-example' };
  expect(allows('Bearer local-example')).toBe(true);
  for (const header of ['', 'local-example', 'Bearer local-exampl', 'Bearer local-example2', 'Bearer local-examplE']) {
    expect(allows(header)).toBe(false);
  }
  delete process.env.ADMIN_PASSWORD;
  expect(allows('Bearer undefined')).toBe(false);
});

test('Vercel counters are shared across instances without using admin credentials or writing addresses', async () => {
  process.env = { ...original, VERCEL: '1', ADMIN_PASSWORD: 'first-example' };
  const writes = new Map<string, { key?: string; count?: number }>();
  const findOneAndUpdate = jest.fn(async ({ _id }, update) => {
    const row = writes.get(_id) ?? { ...update.$setOnInsert };
    if (update.$inc) row.count = (row.count ?? 0) + update.$inc.count;
    writes.set(_id, row);
    return row;
  });
  const updateOne = jest.fn(async () => { throw new Error('A failed count must not matter'); });
  const instance = () => ({ collection: () => ({ createIndex: jest.fn(), findOneAndUpdate, updateOne }) } as unknown as Db);
  const request = (ip: string) => new Request('https://example.test', { headers: { 'x-real-ip': ip } });
  expect(await limited(instance(), request('192.0.2.1'), 'join', 1)).toBe(false);
  process.env.ADMIN_PASSWORD = 'second-example';
  expect(await limited(instance(), request('192.0.2.1'), 'join', 1)).toBe(true);
  expect(await limited(instance(), request('192.0.2.2'), 'join', 1)).toBe(false);
  expect(await limited(instance(), request('192.0.2.1'), 'view', 1)).toBe(false);
  // Only the blocked request reaches the daily totals.
  expect(updateOne.mock.calls).toEqual([[expect.anything(), { $inc: { 'limited.join': 1 } }, expect.anything()]]);
  expect(JSON.stringify([findOneAndUpdate.mock.calls, updateOne.mock.calls])).not.toMatch(/192\.0\.2\.|first-example|second-example/);
});

test('rate limit retries use the original minute even if the lookup crosses the boundary', async () => {
  const updateOne = jest.fn(async () => {});
  const keys = { findOneAndUpdate: async () => null, findOne: async () => ({ _id: 1 }), updateOne };
  const db = { collection: () => keys } as unknown as Db;
  const clock = jest.spyOn(Date, 'now').mockReturnValueOnce(119_999).mockReturnValue(120_001);
  try {
    expect(await authorize(db, { owner: false, key_hash: 'test' })).toEqual({ status: 429, retryAt: 120_000 });
    expect(updateOne).toHaveBeenCalledWith(expect.anything(), { $inc: { 'limited.pro-key': 1 } }, expect.anything());
  } finally {
    clock.mockRestore();
  }
});

test('only the exact granted profile can use DER STANDARD through its MCP key', async () => {
  const account_id = 'acct_' + 'a'.repeat(64);
  const linked = { _id: 0, account_id, derstandard_account_id: account_id };
  const check = (record: object, owner = false, via: 'mcp' | 'market' | 'feedback' = 'mcp') => {
    const db = { collection: () => ({ findOneAndUpdate: async () => record }) } as unknown as Db;
    return authorize(db, { owner, key_hash: 'test' }, via);
  };
  for (const _id of [0, -1]) expect(await check({ ...linked, _id })).toEqual({ status: 200, includeDerStandard: true });
  for (const record of [{ _id: 0 }, { _id: 0, account_id }, { ...linked, _id: 1 },
    { ...linked, account_id: 'acct_' + 'b'.repeat(64) }, { _id: 0, account_id: '', derstandard_account_id: '' }]) {
    expect(await check(record)).toEqual({ status: 200, includeDerStandard: false });
  }
  expect(await check({ _id: 'owner' }, true)).toEqual({ status: 200, includeDerStandard: false });
  expect(await check(linked, true)).toEqual({ status: 200, includeDerStandard: false });
  expect(await check(linked, false, 'market')).toEqual({ status: 200, includeDerStandard: false });
  expect(await check(linked, false, 'feedback')).toEqual({ status: 200, includeDerStandard: false });
});
