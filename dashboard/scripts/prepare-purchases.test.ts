import { afterEach, beforeEach, expect, it, jest } from '@jest/globals';

const mockSteps: string[] = [];
let mockFailure = '';
const mockDb = { collection: () => ({ insertOne: async () => {} }) };
// Records when each step has finished, so a step that is not awaited shows up out of order.
const mockStep = (name: string) => jest.fn(async (..._args: unknown[]) => {
  mockSteps.push(name + ' started');
  await new Promise(resolve => setTimeout(resolve, 5));
  if (name === mockFailure) throw new Error(name + ' failed');
  mockSteps.push(name + ' done');
});
const mockAlerts = mockStep('alerts');
jest.mock('mongodb', () => ({
  ...jest.requireActual<typeof import('mongodb')>('mongodb'),
  MongoClient: class { db = () => mockDb; close = async () => { mockSteps.push('closed'); }; },
}));
jest.mock('../lib/inventory-audit', () => ({ auditInventory: async () => [] }));
jest.mock('../lib/purchase-walks', () => ({ requireWalks: () => {} }));
jest.mock('../lib/ranked-purchases', () => ({ publishRankings: mockStep('ranking') }));
jest.mock('../lib/sale-digest', () => ({ queueDigests: (...args: unknown[]) => mockAlerts(...args) }));
// The job runs outside Next, so loading the real module must not reach for it.
jest.mock('next/server', () => { throw new Error('next/server is not available in the job'); });
jest.mock('next/cache', () => { throw new Error('next/cache is not available in the job'); });
jest.mock('../lib/prepared-market', () => ({
  ...jest.requireActual<typeof import('../lib/prepared-market')>('../lib/prepared-market'),
  publishMarketReports: mockStep('market'),
}));

const { argv, exitCode } = process;
beforeEach(() => {
  mockSteps.length = 0;
  mockFailure = '';
  mockAlerts.mockClear();
  for (const method of ['log', 'table', 'error'] as const) jest.spyOn(console, method).mockImplementation(() => {});
});
afterEach(() => {
  process.argv = argv;
  process.exitCode = exitCode;
  delete process.env.PREPARED_PURCHASES;
  jest.restoreAllMocks();
});

async function run(...flags: string[]) {
  process.argv = [...argv.slice(0, 2), ...flags];
  process.exitCode = 0;
  jest.isolateModules(() => { require('./prepare-purchases'); });
  for (let i = 0; i < 100 && !mockSteps.includes('closed'); i++) await new Promise(resolve => setTimeout(resolve, 10));
  await new Promise(resolve => setImmediate(resolve));
  return process.exitCode;
}

it('starts the Market reports only after the ranking and every alert are finished', async () => {
  expect(await run('--publish', '--alerts')).toBe(0);
  expect(mockSteps).toEqual(['ranking started', 'ranking done', 'alerts started', 'alerts done',
    'market started', 'market done', 'closed']);
  // The alert step gets the database alone, so it picks its own time and recipients.
  expect(mockAlerts.mock.calls).toEqual([[mockDb]]);
});

it('finishes the ranking and the alerts and still fails the job when the Market reports fail', async () => {
  mockFailure = 'market';
  expect(await run('--publish', '--alerts')).toBe(1);
  expect(mockSteps).toEqual(['ranking started', 'ranking done', 'alerts started', 'alerts done', 'market started', 'closed']);
  expect(mockAlerts.mock.calls).toEqual([[mockDb]]);
});

it('queues no alerts unless asked, and prepares nothing without --publish', async () => {
  await run('--publish');
  expect(mockSteps).toContain('market done');
  mockSteps.length = 0;
  await run();
  expect(mockSteps).toEqual(['closed']);
  expect(mockAlerts).not.toHaveBeenCalled();
});
