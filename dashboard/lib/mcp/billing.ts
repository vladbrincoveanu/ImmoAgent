import Stripe from 'stripe';
import type { Db } from 'mongodb';
import { capacity, monthlyEuro } from '@/lib/site';
import { measure, recordFirstPayment } from '@/lib/search-conversions';
import { customerSeats, hash, seats } from './access';
import { deliverInitialKey, deliveryReady, initialKey } from './key-delivery';

export function stripe() {
  const { STRIPE_SECRET_KEY, STRIPE_PRICE_ID, STRIPE_WEBHOOK_SECRET } = process.env;
  if (!STRIPE_SECRET_KEY || !STRIPE_PRICE_ID || !STRIPE_WEBHOOK_SECRET) return null;
  const keyMode = /^(?:rk|sk)_(live|test)_\S+$/.exec(STRIPE_SECRET_KEY)?.[1];
  if (keyMode !== (process.env.VERCEL_ENV === 'production' ? 'live' : 'test')) return null;
  return new Stripe(STRIPE_SECRET_KEY, { maxNetworkRetries: 1, timeout: 8000 });
}

export function correctPrice(price: Stripe.Price) {
  return price.id === process.env.STRIPE_PRICE_ID && price.currency === 'eur'
    && price.unit_amount === monthlyEuro * 100 && price.recurring?.interval === 'month'
    && price.recurring.interval_count === 1 && price.recurring.usage_type === 'licensed';
}

export async function offer(db: Db | null) {
  if (!db || !stripe() || !deliveryReady()) return { checkout: false, remaining: null };
  try {
    const occupied = await seats(db).countDocuments(customerSeats, { timeoutMS: 2000 });
    return { checkout: true, remaining: Math.max(0, capacity - occupied) };
  } catch {
    return { checkout: false, remaining: null };
  }
}

// Re-read Stripe on each notification so out-of-order events cannot replay a
// previously paid invoice. The reservation also binds events to this seat use.
export async function syncSubscription(db: Db, client: Stripe, id: string) {
  const sub = await client.subscriptions.retrieve(id, { expand: ['latest_invoice', 'customer'] });
  const reservation = sub.metadata.immo_reservation;
  if (!reservation) return;
  const filter = { ...customerSeats, reservation, $or: [{ subscription: id }, { subscription: { $exists: false } }] };
  if (sub.status === 'canceled' || sub.status === 'incomplete_expired') {
    await seats(db).deleteOne(filter);
    return;
  }
  const item = sub.items.data[0];
  const invoice = sub.latest_invoice;
  const customer = typeof sub.customer === 'string' ? sub.customer : sub.customer.id;
  const paid = sub.status === 'active' && sub.items.data.length === 1 && item.quantity === 1
    && item.current_period_end * 1000 > Date.now()
    && correctPrice(item.price) && invoice && typeof invoice === 'object'
    && invoice.status === 'paid' && invoice.amount_paid > 0 && invoice.currency === 'eur'
    && invoice.lines.data.some(line => line.period.end >= item.current_period_end && line.amount > 0);
  const collection = seats(db);
  if (!paid) {
    await collection.updateOne(filter, { $set: { subscription: id, customer, state: 'suspended', paid_until: new Date(0) } });
    return;
  }
  const active = { subscription: id, customer, state: 'active' as const, paid_until: new Date(item.current_period_end * 1000) };
  // Renewals and legacy members keep their current key, even during a mail outage.
  const existing = await collection.findOneAndUpdate({ ...filter, key_hash: { $exists: true } },
    { $set: active }, { projection: { key_hash: 1, key_mail: 1 } });
  if (!existing) {
    // Issue the key and schedule delivery atomically before a browser can claim it.
    const issued = await collection.updateOne({
      ...filter, claim_hash: { $exists: true }, key_hash: { $exists: false },
    }, { $set: { ...active, key_hash: hash(initialKey(reservation)), key_mail: { status: 'pending' } } });
    if (!issued.matchedCount) return;
  }
  if (invoice.billing_reason === 'subscription_create') {
    await measure(timeout => recordFirstPayment(db, reservation, timeout));
  }
  if (existing) {
    if (!existing.key_mail || existing.key_mail.status === 'sent' || existing.key_mail.status === 'queued') return;
    if (existing.key_hash !== hash(initialKey(reservation))) throw new Error('Pending key delivery configuration changed');
  }
  // Only accept the address from Stripe. Never store it in plaintext on a seat.
  const email = invoice.customer_email || (typeof sub.customer === 'object' && !sub.customer.deleted
    ? sub.customer.email : null);
  await deliverInitialKey(db, reservation, id, email);
}

export async function applyEvent(db: Db, client: Stripe, event: Stripe.Event) {
  switch (event.type) {
    case 'checkout.session.expired': {
      const session = event.data.object;
      if (session.metadata?.immo_reservation) {
        await seats(db).deleteOne({ reservation: session.metadata.immo_reservation, state: 'reserved' });
      }
      break;
    }
    case 'checkout.session.completed': {
      const session = event.data.object;
      if (session.metadata?.immo_reservation && typeof session.subscription === 'string') {
        await syncSubscription(db, client, session.subscription);
      }
      break;
    }
    case 'invoice.paid':
    case 'invoice.payment_failed': {
      const subscription = event.data.object.parent?.subscription_details?.subscription;
      if (typeof subscription === 'string') await syncSubscription(db, client, subscription);
      break;
    }
    case 'customer.subscription.updated':
    case 'customer.subscription.deleted': {
      const sub = event.data.object;
      if (sub.metadata.immo_reservation) await syncSubscription(db, client, sub.id);
      break;
    }
  }
}
