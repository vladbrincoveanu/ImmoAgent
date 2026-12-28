import type { Db } from 'mongodb';
import { budgetCounts, sharedCounts } from './landing-budget';

jest.mock('next/cache', () => ({ unstable_cache: (load: () => unknown) => load, revalidateTag: jest.fn() }));
jest.mock('next/server', () => ({ after: jest.fn() }));

it('does not repeat a citywide count that just failed for the next visitor', async () => {
  jest.spyOn(console, 'error').mockImplementation(() => {});
  const aggregate = jest.fn(() => ({ toArray: () => Promise.reject(new Error('too slow')) }));
  const db = { collection: () => ({ aggregate }) } as unknown as Db;
  expect(await budgetCounts(db)).toBeNull();
  const attempts = aggregate.mock.calls.length;
  expect(attempts).toBeGreaterThan(0);
  expect(await budgetCounts(db)).toBeNull();
  expect(aggregate).toHaveBeenCalledTimes(attempts);
});

it('keeps the last shared home page if the count fails, but does not fail a build', async () => {
  jest.spyOn(console, 'error').mockImplementation(() => {});
  const db = (toArray: () => Promise<unknown[]>) => ({ collection: () => ({ aggregate: () => ({ toArray }) }) }) as unknown as Db;
  const slow = db(() => Promise.reject(new Error('too slow')));
  await expect(sharedCounts(slow)).rejects.toThrow();
  expect(await sharedCounts(db(async () => []))).toBeNull();
  process.env.NEXT_PHASE = 'phase-production-build';
  try {
    expect(await sharedCounts(slow)).toBeNull();
  } finally {
    delete process.env.NEXT_PHASE;
  }
});
