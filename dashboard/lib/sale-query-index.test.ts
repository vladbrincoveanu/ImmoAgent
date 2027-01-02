import { ObjectId, type Collection, type Db } from 'mongodb';
import { landingSale } from './landing-sale';
import { loadPriceCuts } from './price-cuts';

jest.mock('./default-tab-cache', () => ({
  purchaseTabs: { read: async (_: string, load: () => Promise<unknown>) => ({ page: await load(), loadedAt: 0 }) },
}));

const cursor = (rows: unknown[]) => ({ toArray: async () => rows });
const aggregate = jest.fn((..._: unknown[]) => cursor([]));
const listings = { aggregate, find: () => cursor([{ _id: new ObjectId() }]) };

beforeEach(() => aggregate.mockClear());

// Without a named index, Mongo tries every candidate index on the sale rules' text checks after each restart or index change.
test.each([
  ['price cuts', 1, () => loadPriceCuts({ collection: () => listings } as unknown as Db)],
  ['the homepage example', 2, () => landingSale(listings as unknown as Collection, new AbortController().signal, () => [])],
])('%s names the index for its sale search', async (_, searches, load) => {
  await load();
  expect(aggregate.mock.calls.map(([, options]) => options))
    .toEqual(Array(searches).fill(expect.objectContaining({ hint: { _id: 1 } })));
});
