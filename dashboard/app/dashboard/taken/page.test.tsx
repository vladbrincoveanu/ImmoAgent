import { renderToStaticMarkup } from 'react-dom/server';
import { getDb } from '@/lib/mongodb';
import MarketPage from './page';

jest.mock('next/headers', () => ({ cookies: async () => ({}) }));
jest.mock('@/lib/mongodb', () => ({ getDb: jest.fn(() => ({})) }));
jest.mock('@/lib/market-access', () => ({ canReadReport: async () => { throw new Error('offline'); } }));
jest.mock('../../mcp/mcp.css', () => ({}));
jest.mock('./Market', () => ({ Market: () => { throw new Error('Unexpected dashboard render'); } }));

test('a failed access check offers a retry in the selected district', async () => {
  const html = renderToStaticMarkup(await MarketPage({ searchParams: Promise.resolve({ district: '1020' }) }));
  expect(html).toContain('role="alert"');
  expect(html).toContain('href="/dashboard/taken?district=1020"');
});

test('a missing database offers a retry without carrying invalid filters forward', async () => {
  jest.mocked(getDb).mockReturnValueOnce(null);
  const html = renderToStaticMarkup(await MarketPage({ searchParams: Promise.resolve({ district: 'invalid' }) }));
  expect(html).toContain('href="/dashboard/taken"');
});
