import { renderToStaticMarkup } from 'react-dom/server';
import 'next/dist/server/node-environment-baseline';
import { IncrementalCache } from 'next/dist/server/lib/incremental-cache';
import { workAsyncStorage } from 'next/dist/server/app-render/work-async-storage.external';
import { getDb } from '@/lib/mongodb';
import { floorAreas } from '@/lib/mcp/market';
import { MarketExample } from './MarketExample';

jest.mock('@/lib/mongodb', () => ({ getDb: jest.fn() }));
jest.mock('@/lib/mcp/market', () => ({ floorAreas: jest.fn() }));

// These tests use Next's own cache, because its handling of stale entries and errors is the point.
const query = jest.mocked(floorAreas);
const minute = 60_000, hour = 60 * minute;
const fallback = 'Ask your AI to compare';
const areas = (median: number) => [{ postcode: '1100', listings: 7, median }];
const timeout = new Error('Timed out during socket read');
let clock = Date.UTC(2026, 0, 1);
let cache: IncrementalCache;

class MemoryCache {
  entries = new Map<string, unknown>();
  async get(key: string) { return this.entries.get(key) ?? null; }
  async set(key: string, value: unknown) { this.entries.set(key, { value, lastModified: clock }); }
}

async function view() {
  const store = { route: '/mcp', incrementalCache: cache } as any;
  const html = renderToStaticMarkup(await workAsyncStorage.run(store, MarketExample));
  await Promise.all(Object.values(store.pendingRevalidates ?? {}));
  return html;
}

beforeEach(() => {
  clock += 24 * hour; // An earlier test's failed query no longer matters.
  jest.spyOn(Date, 'now').mockImplementation(() => clock);
  jest.spyOn(performance, 'now').mockImplementation(() => clock - performance.timeOrigin);
  jest.spyOn(console, 'error').mockImplementation(() => {});
  jest.mocked(getDb).mockReturnValue({} as any);
  query.mockReset().mockResolvedValue(areas(80));
  cache = new IncrementalCache({ dev: false, minimalMode: false, requestHeaders: {}, CurCacheHandler: MemoryCache as any,
    getPrerenderManifest: () => ({ preview: { previewModeId: 'test' } }) as any });
});
afterEach(() => jest.restoreAllMocks());

test('refreshes after six hours', async () => {
  expect(await view()).toContain('80 m²');
  clock += 6 * hour - minute;
  await view();
  expect(query).toHaveBeenCalledTimes(1);
  query.mockResolvedValue(areas(90));
  clock += 2 * minute;
  expect(await view()).toContain('80 m²');
  expect(await view()).toContain('90 m²');
  expect(query).toHaveBeenCalledTimes(2);
});

test('a failed refresh keeps the old rows and waits an hour before the next query', async () => {
  await view();
  clock += 7 * hour;
  query.mockRejectedValue(timeout);
  expect(await view()).toContain('80 m²');
  expect(query).toHaveBeenCalledTimes(2);

  clock += hour - minute;
  expect(await view()).toContain('80 m²');
  expect(await view()).toContain('80 m²');
  expect(query).toHaveBeenCalledTimes(2);

  query.mockResolvedValue(areas(90));
  clock += 2 * minute;
  await view();
  expect(await view()).toContain('90 m²');
  expect(query).toHaveBeenCalledTimes(3);
});

test('without old rows a failure shows the fallback and is not cached', async () => {
  query.mockRejectedValue(timeout);
  expect(await view()).toContain(fallback);
  query.mockResolvedValue(areas(90));
  expect(await view()).toContain(fallback);
  expect(query).toHaveBeenCalledTimes(1);
  clock += hour + minute;
  expect(await view()).toContain('90 m²');
});

test('a missing database is not cached as an empty result', async () => {
  jest.mocked(getDb).mockReturnValue(null);
  expect(await view()).toContain(fallback);
  jest.mocked(getDb).mockReturnValue({} as any);
  expect(await view()).toContain('80 m²');
});

test('the cache key does not depend on the compiled source', async () => {
  const key = jest.spyOn(cache, 'generateSimpleCacheKey');
  await view();
  expect(key).toHaveBeenCalledWith('function () { [native code] }-mcp-space-example-[]');
});
