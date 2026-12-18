import { createDecipheriv } from 'node:crypto';
import type { Db } from 'mongodb';
import Stripe from 'stripe';
import { applyEvent, correctPrice, offer, stripe, syncSubscription } from './billing';
import { hash, reserve } from './access';
import { initialKey } from './key-delivery';
import { sendMail } from '../mailer';
import { capacity } from '../site';
import { distribution, saleFilters } from './market';

jest.mock('../mailer', () => ({ sendMail: jest.fn() }));
const mail = jest.mocked(sendMail);
const price = { id: 'price_beta', currency: 'eur', unit_amount: 1900,
  recurring: { interval: 'month', interval_count: 1, usage_type: 'licensed' } } as Stripe.Price;
const paidUntil = Math.floor(Date.now() / 1000) + 3600;
const paid = { id: 'sub_1', status: 'active', customer: 'cus_1', metadata: { immo_reservation: 'hold' },
  items: { data: [{ quantity: 1, current_period_end: paidUntil, price }] },
  latest_invoice: { status: 'paid', currency: 'eur', amount_paid: 1900, customer_email: 'buyer@example.org', lines: { data: [
    { amount: 1900, period: { end: paidUntil } },
  ] } } };

const original = process.env;
beforeEach(() => {
  mail.mockReset().mockResolvedValue({ ok: true });
  process.env = {
    ...original, VERCEL_ENV: 'preview', STRIPE_PRICE_ID: 'price_beta',
    MCP_DELIVERY_SECRET: 'example-only-secret-with-at-least-32-bytes',
    SMTP_USER: 'sender@example.org', SMTP_PASSWORD: 'local-only',
    STRIPE_SECRET_KEY: 'sk_test_local', STRIPE_WEBHOOK_SECRET: 'whsec_local',
  };
});
afterEach(() => { process.env = original; });

function fixture(sub = paid) {
  const updateOne = jest.fn().mockResolvedValue({ matchedCount: 1 });
  const findOneAndUpdate = jest.fn().mockResolvedValue(null);
  const deleteOne = jest.fn();
  const db = { collection: () => ({ updateOne, deleteOne, findOneAndUpdate, countDocuments: async () => 0 }) } as unknown as Db;
  const retrieve = jest.fn().mockResolvedValue(sub);
  const client = { subscriptions: { retrieve } } as unknown as Stripe;
  return { db, client, updateOne, deleteOne, retrieve, findOneAndUpdate };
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

test('paid invoice emails only the MCP credential and stores its digest with the paid period', async () => {
  const { db, client, updateOne } = fixture();
  await syncSubscription(db, client, 'sub_1');
  expect(mail).toHaveBeenCalledTimes(1);
  const { to, html, subject, text } = mail.mock.calls[0][0];
  expect(subject).toBe('Your Immo-Wien Pro MCP key');
  expect(text).toContain('Connect to Immo-Wien');
  expect(html).toContain('Add Immo-Wien');
  expect(to).toBe('buyer@example.org');
  const key = html.match(/immo_mcp_[\w-]{43}/)?.[0];
  expect(key).toBeDefined();
  expect(mail.mock.calls[0][0].text).toContain(key!);
  expect(html).toContain('/api/mcp');
  expect(html).not.toContain('immo_owner_');
  expect(JSON.stringify(updateOne.mock.calls)).not.toContain(key!);
  expect(JSON.stringify(updateOne.mock.calls)).not.toContain(to);
  expect(updateOne).toHaveBeenCalledWith(
    expect.objectContaining({ reservation: 'hold' }),
    { $set: expect.objectContaining({ state: 'active', subscription: 'sub_1', customer: 'cus_1',
      paid_until: new Date(paidUntil * 1000), key_hash: hash(key!) }) },
  );
});

test('a failed delivery requests a webhook retry with the same credential', async () => {
  const { db, client, findOneAndUpdate, updateOne } = fixture();
  mail.mockResolvedValueOnce({ ok: false, error: 'SMTP refused' });
  await expect(syncSubscription(db, client, 'sub_1')).rejects.toThrow();
  expect(updateOne.mock.calls.at(-1)?.[1]).toEqual({ $set: { key_mail: { status: 'pending' } } });
  findOneAndUpdate.mockResolvedValue({ key_hash: hash(initialKey('hold')), key_mail: { status: 'pending' } });
  await syncSubscription(db, client, 'sub_1');
  expect(mail.mock.calls[1][0]).toEqual(mail.mock.calls[0][0]);
});

test('a different delivery secret cannot silently acknowledge an outstanding email', async () => {
  const { db, client, findOneAndUpdate } = fixture();
  findOneAndUpdate.mockResolvedValue({ key_hash: hash('previous credential'), key_mail: { status: 'pending' } });
  await expect(syncSubscription(db, client, 'sub_1')).rejects.toThrow();
  expect(mail).not.toHaveBeenCalled();
});

test('a concurrent delivery that already acquired the mail lease prevents a second send', async () => {
  const { db, client, findOneAndUpdate, updateOne } = fixture();
  findOneAndUpdate.mockResolvedValue({ key_hash: hash(initialKey('hold')), key_mail: { status: 'sending' } });
  updateOne.mockResolvedValue({ matchedCount: 0 });
  await syncSubscription(db, client, 'sub_1');
  expect(mail).not.toHaveBeenCalled();
  expect(updateOne.mock.calls[0][0].$or[1]).toMatchObject({
    'key_mail.status': 'sending', 'key_mail.until': { $lte: expect.any(Date) },
  });
});

test('a missing address retries against the Stripe customer without accepting arbitrary recipients', async () => {
  const { db, client, retrieve, findOneAndUpdate } = fixture();
  const invoice = { ...paid.latest_invoice, customer_email: null };
  retrieve.mockResolvedValueOnce({ ...paid, latest_invoice: invoice });
  await expect(syncSubscription(db, client, 'sub_1')).rejects.toThrow('Key email failed');
  expect(mail).not.toHaveBeenCalled();
  findOneAndUpdate.mockResolvedValue({ key_hash: hash(initialKey('hold')), key_mail: { status: 'pending' } });
  retrieve.mockResolvedValueOnce({ ...paid, latest_invoice: invoice, customer: { id: 'cus_1', email: 'new@example.org' } });
  await syncSubscription(db, client, 'sub_1');
  expect(mail).toHaveBeenCalledWith(expect.objectContaining({ to: 'new@example.org' }));
});

test('only production can queue an encrypted key email for the existing SMTP worker', async () => {
  const { db, client, updateOne } = fixture();
  delete process.env.SMTP_PASSWORD;
  delete process.env.SMTP_USER;
  process.env.MCP_MAIL_QUEUE_KEY = 'ab'.repeat(32);
  expect((await offer(db)).checkout).toBe(false);
  process.env.VERCEL_ENV = 'production';
  process.env.STRIPE_SECRET_KEY = 'rk_live_example';
  expect((await offer(db)).checkout).toBe(true);
  await syncSubscription(db, client, 'sub_1');
  expect(mail).not.toHaveBeenCalled();
  const queued = updateOne.mock.calls.at(-1)?.[1].$set.key_mail;
  expect(queued).toMatchObject({ status: 'queued', due: expect.any(Date), attempts: 0 });
  const key = initialKey('hold');
  expect(JSON.stringify(updateOne.mock.calls)).not.toContain(key);
  expect(JSON.stringify(updateOne.mock.calls)).not.toContain('buyer@example.org');
  const data = Buffer.from(queued.payload, 'base64');
  const decipher = createDecipheriv('aes-256-gcm', Buffer.from(process.env.MCP_MAIL_QUEUE_KEY, 'hex'), data.subarray(0, 12));
  decipher.setAAD(Buffer.from('immoscouter/mcp-mail/v1/hold/' + hash(key)));
  decipher.setAuthTag(data.subarray(-16));
  const message = JSON.parse(Buffer.concat([decipher.update(data.subarray(12, -16)), decipher.final()]).toString());
  expect(message.to).toBe('buyer@example.org');
  expect(message.text).toContain(key);
  expect(message.html).toContain(key);
  process.env.MCP_MAIL_QUEUE_KEY = 'invalid';
  expect((await offer(db)).checkout).toBe(false);
});

test.each([{}, { key_mail: { status: 'sent' } }, { key_mail: { status: 'queued' } }])('renewals keep issued keys without sending again', async seat => {
  const { db, client, findOneAndUpdate, updateOne } = fixture();
  findOneAndUpdate.mockResolvedValue(seat);
  delete process.env.MCP_DELIVERY_SECRET;
  await syncSubscription(db, client, 'sub_1');
  expect(findOneAndUpdate.mock.calls[0][1].$set).toMatchObject({ state: 'active', paid_until: new Date(paidUntil * 1000) });
  expect(updateOne).not.toHaveBeenCalled();
  expect(mail).not.toHaveBeenCalled();
});

test.each(['SMTP_USER', 'SMTP_PASSWORD', 'MCP_DELIVERY_SECRET'])('checkout stays closed without %s', async name => {
  const { db } = fixture();
  expect((await offer(db)).checkout).toBe(true);
  delete process.env[name];
  expect((await offer(db)).checkout).toBe(false);
});

test('a stale event cannot re-enable a canceled subscription', async () => {
  const { db, client, updateOne, deleteOne } = fixture({ ...paid, status: 'canceled' });
  await applyEvent(db, client, { type: 'invoice.paid', data: { object: {
    parent: { subscription_details: { subscription: 'sub_1' } },
  } } } as unknown as Stripe.Event);
  expect(updateOne).not.toHaveBeenCalled();
  expect(mail).not.toHaveBeenCalled();
  expect(deleteOne).toHaveBeenCalledWith(expect.objectContaining({ reservation: 'hold' }));
});

test.each([
  { ...paid, status: 'past_due' },
  { ...paid, items: { data: [{ ...paid.items.data[0], current_period_end: 1 }] } },
  { ...paid, latest_invoice: { ...paid.latest_invoice, amount_paid: 0 } },
  { ...paid, latest_invoice: { ...paid.latest_invoice, status: 'open' } },
  { ...paid, items: { data: [{ ...paid.items.data[0], price: { ...price, id: 'other' } }] } },
])('unpaid and unrelated subscriptions cannot use MCP', async sub => {
  const { db, client, updateOne } = fixture(sub);
  await syncSubscription(db, client, 'sub_1');
  expect(updateOne.mock.calls[0][1].$set.state).toBe('suspended');
  expect(mail).not.toHaveBeenCalled();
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
