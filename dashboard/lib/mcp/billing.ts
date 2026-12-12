import Stripe from 'stripe';
import type { Db } from 'mongodb';
import { capacity, monthlyEuro } from '@/lib/site';
import { seats } from './access';

export function stripe() {
  const { STRIPE_SECRET_KEY, STRIPE_PRICE_ID, STRIPE_WEBHOOK_SECRET } = process.env;
  if (!STRIPE_SECRET_KEY || !STRIPE_PRICE_ID || !STRIPE_WEBHOOK_SECRET) return null;
  if (process.env.VERCEL_ENV === 'production' && !STRIPE_SECRET_KEY.startsWith('sk_live_')) return null;
  if (process.env.VERCEL_ENV !== 'production' && STRIPE_SECRET_KEY.startsWith('sk_live_')) return null;
  return new Stripe(STRIPE_SECRET_KEY, { maxNetworkRetries: 1, timeout: 8000 });
}

export function correctPrice(price: Stripe.Price) {
  return price.id === process.env.STRIPE_PRICE_ID && price.currency === 'eur'
    && price.unit_amount === monthlyEuro * 100 && price.recurring?.interval === 'month'
    && price.recurring.interval_count === 1 && price.recurring.usage_type === 'licensed';
}

export async function offer(db: Db | null) {
  if (!db || !stripe()) return { checkout: false, remaining: null };
  try {
    const occupied = await seats(db).countDocuments({}, { timeoutMS: 2000 });
    return { checkout: true, remaining: Math.max(0, capacity - occupied) };
  } catch {
    return { checkout: false, remaining: null };
  }
}

// Re-read Stripe on each notification so out-of-order events cannot replay a
// previously paid invoice. The reservation also binds events to this seat use.
export async function syncSubscription(db: Db, client: Stripe, id: string) {
  const sub = await client.subscriptions.retrieve(id, { expand: ['latest_invoice'] });
  const reservation = sub.metadata.immo_reservation;
  if (!reservation) return;
  const filter = { reservation, $or: [{ subscription: id }, { subscription: { $exists: false } }] };
  if (sub.status === 'canceled' || sub.status === 'incomplete_expired') {
    await seats(db).deleteOne(filter);
    return;
  }
  const item = sub.items.data[0];
  const invoice = sub.latest_invoice;
  const customer = typeof sub.customer === 'string' ? sub.customer : sub.customer.id;
  const paid = sub.status === 'active' && sub.items.data.length === 1 && item.quantity === 1
    && correctPrice(item.price) && invoice && typeof invoice === 'object'
    && invoice.status === 'paid' && invoice.amount_paid > 0 && invoice.currency === 'eur'
    && invoice.lines.data.some(line => line.period.end >= item.current_period_end && line.amount > 0);
  await seats(db).updateOne(filter, { $set: {
    subscription: id, customer, state: paid ? 'active' : 'suspended',
    paid_until: paid ? new Date(item.current_period_end * 1000) : new Date(0),
  } });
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
