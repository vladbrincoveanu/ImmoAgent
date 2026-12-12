import type { Db } from 'mongodb';
import Stripe from 'stripe';
import { POST } from './route';
import { getDb } from '@/lib/mongodb';
import * as billing from '@/lib/mcp/billing';

jest.mock('@/lib/mongodb', () => ({ getDb: jest.fn() }));

const original = process.env;
afterEach(() => {
  jest.restoreAllMocks();
  process.env = original;
});

test('the webhook checks the raw signature before changing access, including on replay', async () => {
  const secret = 'whsec_local_test';
  process.env = { ...original, STRIPE_PRICE_ID: 'price_local', STRIPE_WEBHOOK_SECRET: secret };
  const client = new Stripe('sk_test_local');
  jest.spyOn(billing, 'stripe').mockReturnValue(client);
  const updateOne = jest.fn();
  const db = { collection: () => ({ updateOne }) } as unknown as Db;
  jest.mocked(getDb).mockReturnValue(db);
  const end = Math.floor(Date.now() / 1000) + 3600;
  const retrieve = jest.spyOn(client.subscriptions, 'retrieve').mockResolvedValue({
    status: 'active', customer: 'cus_local', metadata: { immo_reservation: 'hold' },
    items: { data: [{ quantity: 1, current_period_end: end, price: {
      id: 'price_local', unit_amount: 1900, currency: 'eur', recurring: { interval: 'month', interval_count: 1, usage_type: 'licensed' },
    } }] },
    latest_invoice: { currency: 'eur', amount_paid: 1900, status: 'paid',
      lines: { data: [{ period: { end }, amount: 1900 }] } },
  } as unknown as Stripe.Response<Stripe.Subscription>);
  const payload = JSON.stringify({ id: 'evt_local', object: 'event', type: 'checkout.session.completed',
    data: { object: { subscription: 'sub_local', metadata: { immo_reservation: 'hold' } } } });
  const signature = client.webhooks.generateTestHeaderString({ payload, secret });
  const send = (body: string) => POST(new Request('https://example.test/api/beta/webhook', {
    method: 'POST', headers: { 'Stripe-Signature': signature }, body,
  }));
  expect((await send(payload + ' ')).status).toBe(400);
  expect(retrieve).not.toHaveBeenCalled();
  expect((await send(payload)).status).toBe(200);
  expect((await send(payload)).status).toBe(200);
  expect(updateOne).toHaveBeenCalledTimes(2);
  expect(updateOne.mock.calls[0]).toEqual(updateOne.mock.calls[1]);
  expect(updateOne.mock.calls[0][1].$set).toMatchObject({ state: 'active', paid_until: new Date(end * 1000) });
});
