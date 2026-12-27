import { afterEach, beforeEach, expect, it, jest } from '@jest/globals';

const mockPublish = jest.fn(async (_db: unknown) => ({ ads: 1, reports: 96 }));
const mockDb = {};
const mockClose = jest.fn(async () => {});
jest.mock('mongodb', () => ({
  ...jest.requireActual<typeof import('mongodb')>('mongodb'),
  MongoClient: class { db = (name: string) => name === 'immo' && mockDb; close = mockClose; },
}));
// The job runs outside Next, so loading the real module must not reach for it.
jest.mock('next/server', () => { throw new Error('next/server is not available in the job'); });
jest.mock('next/cache', () => { throw new Error('next/cache is not available in the job'); });
jest.mock('../lib/prepared-market', () => ({
  ...jest.requireActual<typeof import('../lib/prepared-market')>('../lib/prepared-market'),
  publishMarketReports: (db: unknown) => mockPublish(db),
}));

const { exitCode } = process;
beforeEach(() => {
  jest.clearAllMocks();
  for (const method of ['log', 'error'] as const) jest.spyOn(console, method).mockImplementation(() => {});
});
afterEach(() => {
  process.exitCode = exitCode;
  jest.restoreAllMocks();
});

async function run() {
  process.exitCode = 0;
  jest.isolateModules(() => { require('./prepare-market'); });
  await new Promise(resolve => setTimeout(resolve, 20));
  return process.exitCode;
}

it('publishes the reports and fails its step when they cannot be prepared', async () => {
  expect(await run()).toBe(0);
  expect(mockPublish.mock.calls).toEqual([[mockDb]]);
  mockPublish.mockRejectedValueOnce(new Error('offline'));
  expect(await run()).toBe(1);
  expect(mockClose).toHaveBeenCalledTimes(2);
});
