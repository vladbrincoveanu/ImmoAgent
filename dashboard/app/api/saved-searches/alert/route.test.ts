import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import type { NextRequest } from 'next/server';

const mockInsertOne = jest.fn();
const mockCount = jest.fn<(...args: unknown[]) => Promise<number>>();
const mockSeatLookup = jest.fn<(...args: unknown[]) => Promise<{ reservation: string } | null>>();
const mockSeatUpdate = jest.fn<(...args: unknown[]) => Promise<{ matchedCount: number }>>();
const mockSession = {
  abortTransaction: jest.fn(),
  withTransaction: jest.fn((run: () => Promise<boolean>) => run()),
};
const mockDb = {
  client: { withSession: (run: (session: typeof mockSession) => Promise<boolean>) => run(mockSession) },
  collection: (name: string) => name === 'mcp_seats'
    ? { findOne: mockSeatLookup, updateOne: mockSeatUpdate }
    : { insertOne: mockInsertOne, countDocuments: mockCount },
};
const mockGetDb = jest.fn();
const mockSendMail = jest.fn<
  (_options: Record<string, unknown>) => Promise<{ ok: boolean; error?: string }>
>();
const mockConfirmationEmail = jest.fn(() => '<p>confirm</p>');

class MockObjectId {
  constructor(readonly value = '507f1f77bcf86cd799439011') {}

  toString() {
    return this.value;
  }
}

jest.mock('@/lib/mongodb', () => ({
  getDb: mockGetDb,
  ObjectId: MockObjectId,
}), { virtual: true });

jest.mock('@/lib/mailer', () => ({
  sendMail: mockSendMail,
  confirmationEmail: mockConfirmationEmail,
}), { virtual: true });

import { POST } from './route';

function request(body: Record<string, unknown>): NextRequest {
  return {
    headers: new Headers(), cookies: { get: () => ({ value: 'test-device' }) },
    json: async () => body,
  } as unknown as NextRequest;
}

beforeEach(() => {
  jest.clearAllMocks();
  mockSeatLookup.mockResolvedValue({ reservation: 'paid-reservation' });
  mockCount.mockResolvedValue(0);
  mockSeatUpdate.mockResolvedValue({ matchedCount: 1 });
  mockGetDb.mockReturnValue(mockDb);
  mockSendMail.mockResolvedValue({ ok: false, error: 'SMTP unavailable' });
  delete process.env.NEXT_PUBLIC_APP_URL;
  delete process.env.VERCEL_URL;
});

describe('POST /api/saved-searches/alert kinds', () => {
  it('only accepts a matching active paid device, never a caller-provided reservation', async () => {
    mockSeatLookup.mockResolvedValueOnce(null);
    const res = await POST(request({ email: 'tenant@example.org', kind: 'keyword', pro_reservation: 'paid-reservation' }));
    expect(res.status).toBe(402);
    expect(mockSeatLookup).toHaveBeenCalledWith({
      _id: { $not: { $lte: 0 } }, state: 'active', paid_until: { $gt: expect.any(Date) },
      alert_sessions: { $elemMatch: { digest: expect.stringMatching(/^[a-f0-9]{64}$/), expires: { $gt: expect.any(Date) } } },
    }, { projection: { reservation: 1 } });
    expect(mockInsertOne).not.toHaveBeenCalled();
    expect(mockSendMail).not.toHaveBeenCalled();
  });

  it('checks saved alerts in the transaction before creating a new mail job', async () => {
    mockCount.mockResolvedValueOnce(50);
    const res = await POST(request({ email: 'tenant@example.org' }));
    expect(res.status).toBe(409);
    expect(mockCount).toHaveBeenCalledWith({ pro_reservation: 'paid-reservation' }, { limit: 50, session: mockSession });
    expect(mockInsertOne).not.toHaveBeenCalled();
    expect(mockSendMail).not.toHaveBeenCalled();
  });

  it('aborts the alert and its queued work if membership changes during creation', async () => {
    mockSeatUpdate.mockResolvedValueOnce({ matchedCount: 0 });
    const res = await POST(request({ email: 'tenant@example.org' }));
    expect(res.status).toBe(402);
    expect(mockInsertOne).toHaveBeenCalledWith(expect.anything(), { session: mockSession });
    expect(mockSeatUpdate).toHaveBeenCalledWith(expect.objectContaining({
      reservation: 'paid-reservation', state: 'active', paid_until: { $gt: expect.any(Date) },
      alert_sessions: { $elemMatch: { digest: expect.any(String), expires: { $gt: expect.any(Date) } } },
    }), expect.anything(), { session: mockSession });
    expect(mockSession.abortTransaction).toHaveBeenCalledTimes(1);
    expect(mockSendMail).not.toHaveBeenCalled();
  });

  it('fails closed without sending confirmation if the transaction fails', async () => {
    mockSeatUpdate.mockRejectedValueOnce(new Error('database unavailable'));
    const res = await POST(request({ email: 'tenant@example.org' }));
    expect(res.status).toBe(503);
    expect(mockSendMail).not.toHaveBeenCalled();
  });

  it('uses the same upfront ceiling as MCP without silently discarding an invalid filter', async () => {
    for (const max_contribution of [-1, 1000001, '1e500', true]) {
      const res = await POST(request({ telegram_chat_id: '-100123456', filters: { max_contribution } }));
      expect(res.status).toBe(400);
    }
    expect(mockInsertOne).not.toHaveBeenCalled();
    const res = await POST(request({ telegram_chat_id: '-100123456', filters: { max_contribution: 1000000 } }));
    expect(res.status).toBe(201);
  });

  it('sends confirmation immediately with SMTP credentials in production', async () => {
    const env = process.env;
    try {
      process.env = { ...env, VERCEL_ENV: 'production', SMTP_USER: 'test', SMTP_PASSWORD: 'fixture' };
      mockSendMail.mockResolvedValue({ ok: true });
      const res = await POST(request({ email: 'tenant@example.org' }));
      expect(await res.json()).toMatchObject({ email_queued: false, email_sent: true });
      expect(mockSendMail).toHaveBeenCalledTimes(1);
    } finally { process.env = env; }
  });

  it('does not self-confirm a Telegram-only subscription', async () => {
    const response = await POST(request({
      kind: 'mygewo',
      telegram_chat_id: '-100123456',
    }));
    const body = await response.json() as { confirmed: boolean; message: string };

    expect(response.status).toBe(201);
    expect(body.confirmed).toBe(false);
    expect(body.message).toBe('Subscription active — alerts will arrive on Telegram.');
    expect(mockInsertOne).toHaveBeenCalledWith(
      expect.objectContaining({ confirmed: false }), { session: mockSession });
  });

  it('accepts an all-MyGEWO alert kind', async () => {
    const response = await POST(request({
      kind: 'mygewo',
      telegram_chat_id: '-100123456',
    }));
    const body = await response.json() as { kind: string };

    expect(response.status).toBe(201);
    expect(body.kind).toBe('mygewo');
    expect(mockInsertOne).toHaveBeenCalledWith(
      expect.objectContaining({ kind: 'mygewo' }), { session: mockSession });
  });

  it('rejects an unknown alert kind before storing it', async () => {
    const response = await POST(request({
      kind: 'not-a-feed',
      telegram_chat_id: '-100123456',
    }));
    const body = await response.json() as { error: string };

    expect(response.status).toBe(400);
    expect(body.error).toBe('Invalid kind');
    expect(mockInsertOne).not.toHaveBeenCalled();
  });

  it('queues confirmation on the paid alert when production uses the mail worker', async () => {
    const env = process.env;
    try {
      process.env = { ...env, VERCEL_ENV: 'production', SMTP_USER: '', SMTP_PASSWORD: '' };
      const res = await POST(request({ email: 'tenant@example.org', filters: { district: '1010', max_contribution: 0 } }));
      expect(await res.json()).toMatchObject({ email_queued: true, email_sent: false });
      expect(mockInsertOne).toHaveBeenCalledWith(expect.objectContaining({
        pro_reservation: 'paid-reservation', filters: { district: '1010', max_contribution: 0 },
        mail: { confirmation: { status: 'pending', attempts: 0, due: expect.any(Date) } },
      }), { session: mockSession });
      expect(mockSendMail).not.toHaveBeenCalled();
    } finally { process.env = env; }
  });

  it('rejects invalid postcodes and inverted ranges', async () => {
    for (const filters of [{ district: '1099' }, { min_area: 70, max_area: 20 }, { min_rooms: 4, max_rooms: 2 }]) {
      const res = await POST(request({ email: 'tenant@example.org', filters }));
      expect(res.status).toBe(400);
    }
    expect(mockInsertOne).not.toHaveBeenCalled();
  });

  it.each([
    ['preview', 'https://preview.example.org'],
    ['production', 'https://immo-wien.xyz'],
  ])('uses the correct confirmation link in %s', async (environment, origin) => {
    const env = process.env;
    try {
      process.env = {
        ...env, VERCEL_ENV: environment, NEXT_PUBLIC_APP_URL: 'https://preview.example.org',
        VERCEL_URL: 'another-deployment.vercel.app', SMTP_USER: 'test', SMTP_PASSWORD: 'test',
      };
      mockSendMail.mockResolvedValue({ ok: true });
      const response = await POST(request({ email: 'user@example.at' }));
      expect(response.status).toBe(201);
      expect(mockConfirmationEmail).toHaveBeenCalledWith(
        'user@example.at', {}, expect.stringContaining(origin + '/api/saved-searches/confirm?token='),
      );
    } finally { process.env = env; }
  });
});
