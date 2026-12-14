import type { Db } from 'mongodb';
import Stripe from 'stripe';
import { applyEvent, correctPrice, stripe, syncSubscription } from './billing';
import { reserve } from './access';
import { capacity } from '../site';
import { distribution, saleFilters } from './market';

const price = { id: 'price_beta', currency: 'eur', unit_amount: 1900,
  recurring: { interval: 'month', interval_count: 1, usage_type: 'licensed' } } as Stripe.Price;
const paidUntil = Math.floor(Date.now() / 1000) + 3600;
const paid = { id: 'sub_1', status: 'active', customer: 'cus_1', metadata: { immo_reservation: 'hold' },
  items: { data: [{ quantity: 1, current_period_end: paidUntil, price }] },
  latest_invoice: { status: 'paid', currency: 'eur', amount_paid: 1900, lines: { data: [
    { amount: 1900, period: { end: paidUntil } },
  ] } } };

const original = process.env;
beforeEach(() => {
  process.env = {
    ...original, VERCEL_ENV: 'preview', STRIPE_PRICE_ID: 'price_beta',
    STRIPE_SECRET_KEY: 'sk_test_local', STRIPE_WEBHOOK_SECRET: 'whsec_local',
  };
});
afterEach(() => { process.env = original; });

function fixture(sub = paid) {
  const updateOne = jest.fn();
  const deleteOne = jest.fn();
  const db = { collection: () => ({ updateOne, deleteOne }) } as unknown as Db;
  const retrieve = jest.fn().mockResolvedValue(sub);
  const client = { subscriptions: { retrieve } } as unknown as Stripe;
  return { db, client, updateOne, deleteOne, retrieve };
}

test.each([
  ['production', 'rk_live_example', true],
  ['production', 'sk_live_example', true],
  ['production', 'rk_test_example', false],
  ['production', 'sk_test_example', false],
  ['production', 'pk_live_example', false],
  ['production', 'rk_live_', false],
  ['preview', 'rk_live_example', false],
  ['preview', 'sk_live_example', false],
  ['preview', 'rk_test_example', true],
  ['development', 'sk_test_example', true],
  ['development', 'rk_live_example', false],
  [undefined, 'rk_live_example', false],
  [undefined, 'rk_test_example', true],
  [undefined, 'pk_test_example', false],
  [undefined, 'invalid', false],
] as const)('Stripe in %s with %s has enabled=%s', (environment, key, enabled) => {
  if (environment === undefined) delete process.env.VERCEL_ENV;
  else process.env.VERCEL_ENV = environment;
  process.env.STRIPE_SECRET_KEY = key;
  expect(stripe() !== null).toBe(enabled);
});

test('checkout fails closed without signed webhooks and validates the monthly price', () => {
  expect(stripe()).not.toBeNull();
  delete process.env.STRIPE_WEBHOOK_SECRET;
  expect(stripe()).toBeNull();
  expect(correctPrice(price)).toBe(true);
  expect(correctPrice({ ...price, currency: 'usd' })).toBe(false);
  expect(correctPrice({ ...price, unit_amount: 19000 })).toBe(false);
  expect(correctPrice({ ...price, recurring: null })).toBe(false);
});

test('a paid invoice can activate only the matching reservation through its current paid period', async () => {
  const { db, client, updateOne } = fixture();
  await syncSubscription(db, client, 'sub_1');
  expect(updateOne).toHaveBeenCalledWith(
    expect.objectContaining({ reservation: 'hold' }),
    { $set: { state: 'active', subscription: 'sub_1', customer: 'cus_1', paid_until: new Date(paidUntil * 1000) } },
  );
});

test('a stale event cannot re-enable a canceled subscription', async () => {
  const { db, client, updateOne, deleteOne } = fixture({ ...paid, status: 'canceled' });
  await applyEvent(db, client, { type: 'invoice.paid', data: { object: {
    parent: { subscription_details: { subscription: 'sub_1' } },
  } } } as unknown as Stripe.Event);
  expect(updateOne).not.toHaveBeenCalled();
  expect(deleteOne).toHaveBeenCalledWith(expect.objectContaining({ reservation: 'hold' }));
});

test.each([
  { ...paid, status: 'past_due' },
  { ...paid, latest_invoice: { ...paid.latest_invoice, amount_paid: 0 } },
  { ...paid, latest_invoice: { ...paid.latest_invoice, status: 'open' } },
  { ...paid, items: { data: [{ ...paid.items.data[0], price: { ...price, id: 'other' } }] } },
])('unpaid and unrelated subscriptions cannot use MCP', async sub => {
  const { db, client, updateOne } = fixture(sub);
  await syncSubscription(db, client, 'sub_1');
  expect(updateOne.mock.calls[0][1].$set.state).toBe('suspended');
});

test('expired checkout only releases an unpaid reservation', async () => {
  const { db, client, deleteOne } = fixture();
  await applyEvent(db, client, { type: 'checkout.session.expired', data: { object: {
    metadata: { immo_reservation: 'hold' },
  } } } as unknown as Stripe.Event);
  expect(deleteOne).toHaveBeenCalledWith({ reservation: 'hold', state: 'reserved' });
});

test('concurrent buyers competing for the last spot cannot exceed 50', async () => {
  const occupied = new Set(Array.from({ length: capacity - 1 }, (_, i) => i + 1));
  const db = { collection: () => ({
    distinct: async () => [...occupied],
    insertOne: async (s: { _id: number }) => {
      if (occupied.has(s._id)) throw Object.assign(new Error('duplicate key'), { code: 11000 });
      occupied.add(s._id);
    },
  }) } as unknown as Db;
  const results = await Promise.all([reserve(db, 'test', 'first'), reserve(db, 'test', 'second')]);
  expect(results.filter(Boolean)).toHaveLength(1);
  expect(occupied.size).toBe(50);
});

test('market figures skip missing data, include known zeros, and accept only valid filters', () => {
  expect(distribution([0, 100, -1, 200, 300, undefined, null, NaN])).toEqual({ n: 4, p25: 75, median: 150, p75: 225 });
  expect(distribution([]).median).toBeNull();
  expect(saleFilters.safeParse({ districts: ['1010', '1230'] }).success).toBe(true);
  expect(saleFilters.safeParse({ districts: ['1240'] }).success).toBe(false);
  expect(saleFilters.safeParse({ $where: 'anything' }).success).toBe(false);
});
