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
  const instance = () => ({ collection: () => ({ createIndex: jest.fn(), findOneAndUpdate }) } as unknown as Db);
  const request = (ip: string) => new Request('https://example.test', { headers: { 'x-real-ip': ip } });
  expect(await limited(instance(), request('192.0.2.1'), 'join', 1)).toBe(false);
  process.env.ADMIN_PASSWORD = 'second-example';
  expect(await limited(instance(), request('192.0.2.1'), 'join', 1)).toBe(true);
  expect(await limited(instance(), request('192.0.2.2'), 'join', 1)).toBe(false);
  expect(await limited(instance(), request('192.0.2.1'), 'view', 1)).toBe(false);
  expect(JSON.stringify(findOneAndUpdate.mock.calls)).not.toMatch(/192\.0\.2\.|first-example|second-example/);
});

test('rate limit retries use the original minute even if the lookup crosses the boundary', async () => {
  const keys = { updateOne: async () => ({ matchedCount: 0 }), findOne: async () => ({ _id: 1 }) };
  const db = { collection: () => keys } as unknown as Db;
  const clock = jest.spyOn(Date, 'now').mockReturnValueOnce(119_999).mockReturnValue(120_001);
  try {
    expect(await authorize(db, { owner: false, key_hash: 'test' })).toEqual({ status: 429, retryAt: 120_000 });
  } finally {
    clock.mockRestore();
  }
});
