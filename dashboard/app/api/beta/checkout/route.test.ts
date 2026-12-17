import type { Db } from 'mongodb';
import Stripe from 'stripe';
import { NextRequest, NextResponse } from 'next/server';
import { POST } from './route';
import { getDb } from '@/lib/mongodb';
import * as billing from '@/lib/mcp/billing';
import { hash } from '@/lib/mcp/access';

jest.mock('@/lib/mongodb', () => ({ getDb: jest.fn() }));
const original = process.env;
afterEach(() => {
  jest.restoreAllMocks();
  process.env = original;
});

test('checkout holds a spot without activating it and releases the hold if Stripe fails', async () => {
  process.env = { ...original, STRIPE_PRICE_ID: 'price_local', VERCEL: '',
    MCP_DELIVERY_SECRET: 'test-only-credential-with-32-characters', SMTP_USER: 'sender@example.org', SMTP_PASSWORD: '' };
  const client = new Stripe('sk_test_local');
  jest.spyOn(billing, 'stripe').mockReturnValue(client);
  const insertOne = jest.fn();
  const deleteOne = jest.fn();
  const updateOne = jest.fn().mockResolvedValue({});
  const db = { collection: () => ({ distinct: async () => [], insertOne, deleteOne, updateOne }) } as unknown as Db;
  jest.mocked(getDb).mockReturnValue(db);
  jest.spyOn(client.prices, 'retrieve').mockResolvedValue({
    id: 'price_local', active: true, unit_amount: 1900, currency: 'eur',
    recurring: { interval: 'month', interval_count: 1, usage_type: 'licensed' },
  } as Stripe.Response<Stripe.Price>);
  const create = jest.spyOn(client.checkout.sessions, 'create').mockResolvedValueOnce({
    id: 'cs_test', url: 'https://checkout.stripe.com/example',
  } as Stripe.Response<Stripe.Checkout.Session>).mockRejectedValueOnce(new Error('unavailable'));
  const checkout = () => POST(new NextRequest('https://example.test/api/beta/checkout', {
    method: 'POST', body: JSON.stringify({ source: 'launch' }),
  }));
  expect((await checkout()).status).toBe(503);
  expect(create).not.toHaveBeenCalled();
  expect(insertOne).not.toHaveBeenCalled();
  process.env.SMTP_PASSWORD = 'test-only';
  const res = await checkout();
  expect(res.status).toBe(200);
  expect(await res.json()).toEqual({ url: 'https://checkout.stripe.com/example' });
  if (!(res instanceof NextResponse)) throw new Error('Expected a checkout session');
  const cookie = res.cookies.get('immo_checkout')!;
  expect(cookie.httpOnly).toBe(true);
  expect(cookie.secure).toBe(true);
  const seat = insertOne.mock.calls[0][0];
  expect(seat).toMatchObject({ _id: 1, state: 'reserved', claim_hash: hash(cookie.value), source: 'launch' });
  expect(create.mock.calls[0][0]).toMatchObject({
    mode: 'subscription', line_items: [{ price: 'price_local', quantity: 1 }],
    subscription_data: { metadata: { immo_reservation: seat.reservation } },
  });
  expect((await checkout()).status).toBe(503);
  expect(deleteOne).toHaveBeenCalledWith({ reservation: insertOne.mock.calls[1][0].reservation, state: 'reserved' });
});
