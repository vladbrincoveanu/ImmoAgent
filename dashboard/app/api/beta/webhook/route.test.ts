import type { Db } from 'mongodb';
import Stripe from 'stripe';
import { POST } from './route';
import { getDb } from '@/lib/mongodb';
import * as billing from '@/lib/mcp/billing';
import * as mailer from '@/lib/mailer';
import { hash } from '@/lib/mcp/access';
import { initialKey } from '@/lib/mcp/key-delivery';

jest.mock('@/lib/mongodb', () => ({ getDb: jest.fn() }));

const original = process.env;
afterEach(() => {
  jest.restoreAllMocks();
  process.env = original;
});

test('the webhook checks the raw signature before changing access, including on replay', async () => {
  const secret = 'whsec_local_test';
  process.env = { ...original, STRIPE_PRICE_ID: 'price_local', STRIPE_WEBHOOK_SECRET: secret,
    MCP_DELIVERY_SECRET: 'test-only-credential-with-32-characters' };
  const client = new Stripe('sk_test_local');
  jest.spyOn(billing, 'stripe').mockReturnValue(client);
  const mail = jest.spyOn(mailer, 'sendMail').mockResolvedValueOnce({ ok: false }).mockResolvedValue({ ok: true });
  const updateOne = jest.fn().mockResolvedValue({ matchedCount: 1 });
  const findOneAndUpdate = jest.fn().mockResolvedValueOnce(null)
    .mockResolvedValueOnce({ key_hash: hash(initialKey('hold')), key_mail: { status: 'pending' } })
    .mockResolvedValue({ key_mail: { status: 'sent' } });
  const db = { collection: () => ({ updateOne, findOneAndUpdate }) } as unknown as Db;
  jest.mocked(getDb).mockReturnValue(db);
  const end = Math.floor(Date.now() / 1000) + 3600;
  const retrieve = jest.spyOn(client.subscriptions, 'retrieve').mockResolvedValue({
    status: 'active', customer: 'cus_local', metadata: { immo_reservation: 'hold' },
    items: { data: [{ quantity: 1, current_period_end: end, price: {
      id: 'price_local', unit_amount: 1900, currency: 'eur', recurring: { interval: 'month', interval_count: 1, usage_type: 'licensed' },
    } }] },
    latest_invoice: { currency: 'eur', amount_paid: 1900, status: 'paid', customer_email: 'buyer@example.org',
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
  expect(mail).not.toHaveBeenCalled();
  expect((await send(payload)).status).toBe(503);
  expect((await send(payload)).status).toBe(200);
  expect((await send(payload)).status).toBe(200);
  expect(mail).toHaveBeenCalledTimes(2);
  expect(mail.mock.calls[0]).toEqual(mail.mock.calls[1]);
  expect(mail.mock.calls[0][0].to).toBe('buyer@example.org');
  expect(updateOne.mock.calls[0][1].$set).toMatchObject({ state: 'active', paid_until: new Date(end * 1000) });
});
