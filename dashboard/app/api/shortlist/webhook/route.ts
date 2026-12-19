import type { NextRequest } from 'next/server';
import Stripe from 'stripe';
import { getDb } from '@/lib/mongodb';
import { error, privateHeaders } from '@/lib/mcp/access';
import { enabled, isId } from '@/lib/shortlist/config';
import { orders } from '@/lib/shortlist/orders';
import { sync, testSession } from '@/lib/shortlist/billing';

export async function POST(req: NextRequest) {
  const secret = process.env.SHORTLIST_WEBHOOK_SECRET;
  if (!enabled() || !secret) return error(404,'Unavailable');
  let event: Stripe.Event;
  try {
    event = Stripe.webhooks.constructEvent(await req.text(),req.headers.get('stripe-signature') ?? '',secret);
  } catch {
    return error(400,'Invalid signature');
  }
  if (event.livemode !== false) return error(400,'Test events only');
  const ok = () => Response.json({received:true},{headers:privateHeaders});
  if (event.type !== 'checkout.session.completed' && event.type !== 'checkout.session.expired' &&
      event.type !== 'checkout.session.async_payment_succeeded') return ok();
  const session = event.data.object;
  const id = session.metadata?.immo_shortlist;
  if (!isId(id) || !testSession.test(session.id) || session.livemode !== false) return ok();
  try {
    const db = getDb();
    if (!db) return error(503,'Unavailable');
    const order = await orders(db).findOne({_id:id,status:'pending'});
    if (order && (!order.checkout || order.checkout === session.id))
      await sync(db,req,order,'webhook',session.id);
    return ok();
  } catch {
    return error(503,'Retry event');
  }
}
