import { getDb } from './mongodb';
import { listingSitemap } from './listing-sitemap';
import { site } from './site';

jest.mock('./mongodb', () => ({ getDb: jest.fn() }));
jest.mock('next/server', () => ({ connection: jest.fn() }));

afterEach(() => jest.restoreAllMocks());

test('an empty inventory still has its public landing page', async () => {
  jest.mocked(getDb).mockReturnValue({} as NonNullable<ReturnType<typeof getDb>>);
  const response = await listingSitemap('/coop', async () => []);
  expect(response.status).toBe(200);
  expect(await response.text()).toContain('<loc>' + site + '/coop</loc>');
});

test('a failed inventory read cannot publish a successful, empty replacement', async () => {
  jest.mocked(getDb).mockReturnValue({} as NonNullable<ReturnType<typeof getDb>>);
  jest.spyOn(console, 'error').mockImplementation(() => {});
  const response = await listingSitemap('/dashboard', async () => { throw new Error('test timeout'); });
  expect(response.status).toBe(503);
  expect(response.headers.get('Cache-Control')).toBe('no-store');
  expect(response.headers.get('Retry-After')).toBe('60');
  expect(await response.text()).toBe('');
});
