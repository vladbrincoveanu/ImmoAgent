import { NextRequest } from 'next/server';
import { getDb } from '@/lib/mongodb';
import { hash, nonce } from '@/lib/mcp/access';
import { sessionCookie } from '@/lib/user';
import { POST } from './route';

jest.mock('@/lib/mongodb', () => ({ getDb: jest.fn() }));

afterEach(() => { jest.useRealTimers(); });

test('a slow account deletion aborts before commit and asks the user to retry', async () => {
  jest.useFakeTimers();
  const commit = jest.fn();
  const session = {
    async withTransaction(run: () => Promise<boolean>) {
      const result = await run();
      commit();
      return result;
    },
  };
  (getDb as jest.Mock).mockReturnValue({
    client: { withSession: (run: (s: typeof session) => Promise<boolean>) => run(session) },
    collection: () => ({
      findOne: async () => ({ _id: 'acct_example' }),
      deleteOne: async () => ({ deletedCount: 1 }),
      findOneAndDelete: async () => null,
      deleteMany: async () => { jest.advanceTimersByTime(8100); },
    }),
  });
  const token = nonce();
  const origin = 'https://immo-wien.xyz';
  const response = await POST(new NextRequest(origin + '/api/account', {
    method: 'POST',
    headers: { host: new URL(origin).host, origin, cookie: sessionCookie + '=' + token },
    body: new URLSearchParams({ action: 'delete', confirm: 'DELETE', form: hash('form/' + token) }),
  }));
  expect(commit).not.toHaveBeenCalled();
  expect(response.headers.get('location')).toBe(origin + '/account?error=update');
  expect(response.headers.get('set-cookie')).toBeNull();
});
