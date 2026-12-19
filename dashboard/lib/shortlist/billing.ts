import type { Db } from 'mongodb';
import type { NextRequest } from 'next/server';
import Stripe from 'stripe';
import { accountOrigin } from '@/lib/user';
import { enabled, localSandbox } from './config';
import { orders, type Order } from './orders';
import { PRICE } from './search';

type Session = Stripe.Checkout.Session;
export const testSession = /^cs_test_[a-zA-Z0-9]+$/;
const testKey = () => {
  const key = process.env.SHORTLIST_STRIPE_SECRET_KEY;
  return key && /^(sk|rk)_test_\S+$/.test(key) ? key : null;
};
export function billingReady(host: string | null) {
  return enabled() && Boolean(process.env.SHORTLIST_WEBHOOK_SECRET && (localSandbox(host) || testKey()));
}

export function checkoutParams(order: Order, origin: string): Stripe.Checkout.SessionCreateParams {
  const metadata = { immo_shortlist: order._id };
  return {
    mode:'payment', allowed_payment_method_types:['card'], adaptive_pricing:{enabled:false}, locale:'en',
    line_items:[{quantity:1,price_data:{currency:'eur',unit_amount:PRICE,
      product_data:{name:'Immo-Wien · One Vienna shortlist'}}}],
    client_reference_id:order._id, metadata, payment_intent_data:{metadata},
    success_url:origin + '/api/shortlist/return?order=' + order._id,
    cancel_url:origin + '/shortlist?payment=' + order._id,
    expires_at:Math.floor(order.created.getTime()/1000) + 35*60,
  };
}

// A dev-only CLI login avoids exporting credentials into the working tree.
// Use the same arguments as the SDK. No caller can supply a command or a CLI option.
function fields(value: unknown, key = ''): string[] {
  return value && typeof value === 'object'
    ? Object.entries(value).flatMap(([name,v]) => fields(v,key ? key+'['+name+']' : name))
    : ['-d',key + '=' + value];
}

async function client(req: NextRequest) {
  const host = req.headers.get('host');
  if (!billingReady(host)) throw Error('Checkout disabled');
  if (localSandbox(host)) {
    const {execFile} = await import('node:child_process');
    const {promisify} = await import('node:util');
    const { PATH, HOME, NODE_ENV, TMPDIR } = process.env;
    const env = { PATH, HOME, NODE_ENV, TMPDIR };
    async function run(...args: string[]) {
      const {stdout} = await promisify(execFile)('stripe',[...args,'--color','off'],{timeout:20000,env,encoding:'utf8'});
      const result = JSON.parse(stdout);
      if (result.error) {
        if (result.error.type === 'invalid_request_error') throw new Rejected();
        throw Error('Stripe sandbox unavailable');
      }
      return result;
    }
    return {
      async create(data: Stripe.Checkout.SessionCreateParams, key: string): Promise<Session> {
        const profile = await run('whoami','--format','json');
        if (profile.mode !== 'test' || !profile.authorized || profile.display_name !== 'ImmoScouter sandbox')
          throw new Rejected();
        return run('checkout','sessions','create','--confirm','--idempotency',key,...fields(data));
      },
      retrieve: (id: string): Promise<Session> => run('checkout','sessions','retrieve',id,'--expand','payment_intent'),
      expire: (id: string) => run('checkout','sessions','expire',id,'--confirm','--idempotency','cancel-'+id),
    };
  }
  const sdk = new Stripe(testKey()!,{ timeout:8000,maxNetworkRetries:1 });
  const api = sdk.checkout.sessions;
  return {
    create: (data: Stripe.Checkout.SessionCreateParams, key: string) => api.create(data,{idempotencyKey:key}),
    retrieve: (id: string) => api.retrieve(id,{expand:['payment_intent']}),
    expire: (id: string) => api.expire(id,{}, {idempotencyKey:'cancel-'+id}),
  };
}

class Rejected extends Error {}
export function verify(order: Order, s: Session) {
  if (s.object !== 'checkout.session' || s.livemode !== false || !testSession.test(s.id) ||
      s.mode !== 'payment' || s.subscription != null || order.checkout && order.checkout !== s.id ||
      s.metadata?.immo_shortlist !== order._id || s.client_reference_id !== order._id ||
      s.currency !== 'eur' || s.amount_total !== PRICE || order.cents !== PRICE) throw Error('Wrong payment');
  if (s.status === 'expired' && s.payment_status === 'unpaid') return {status:'expired' as const};
  if (s.status === 'open' && s.payment_status === 'unpaid' && s.url) {
    const url = new URL(s.url);
    if (url.origin !== 'https://checkout.stripe.com' || !['/c/pay/','/g/pay/'].some(p=>url.pathname === p+s.id))
      throw Error('Unexpected checkout URL');
    return {status:'pending' as const, url:s.url};
  }
  const intent = s.payment_intent;
  if (s.status !== 'complete' || s.payment_status !== 'paid' || !intent || typeof intent !== 'object' ||
      !intent.id.startsWith('pi_') || intent.livemode !== false || intent.status !== 'succeeded' ||
      intent.amount_received !== PRICE || intent.currency !== 'eur' || intent.metadata.immo_shortlist !== order._id)
    throw Error('Payment not verified');
  return {status:'paid' as const,intent:intent.id};
}

// The frozen order itself is the entitlement. Only a verified pending → paid
// update grants access, independent of browser return and webhook ordering.
export async function sync(db: Db, req: NextRequest, order: Order, action: 'start'|'return'|'cancel'|'webhook', eventId?: string) {
  if (order.status !== 'pending') return {status:order.status};
  const api = await client(req);
  const id = order.checkout || eventId;
  if (id && !testSession.test(id)) throw Error('Invalid session');
  let session: Session;
  if (id) {
    if (action === 'cancel') {
      try { await api.expire(id); } catch { /* Payment may have won the race. */ }
    }
    session = await api.retrieve(id);
    if (session.id !== id) throw Error('Invalid Stripe response');
  } else {
    if (action === 'return') throw Error('Checkout has not started');
    try {
      session = await api.create(checkoutParams(order,accountOrigin(req)),'shortlist-'+order._id);
    } catch (e) {
      // Only a definitive rejection can release this slot. Retry timeouts with the same key.
      if (e instanceof Rejected || e instanceof Stripe.errors.StripeInvalidRequestError)
        await orders(db).updateOne({_id:order._id,status:'pending',checkout:{$exists:false}},{$set:{status:'expired'}});
      throw e;
    }
    if (action === 'cancel') {
      verify(order,session);
      await api.expire(session.id);
      session = await api.retrieve(session.id);
    }
  }
  const state = verify(order,session);
  const latest = await orders(db).findOneAndUpdate({_id:order._id,status:'pending',
    $or:[{checkout:session.id},{checkout:{$exists:false}}]},{$set:{
    checkout:session.id,status:state.status,...(state.status === 'paid' && {
      intent:state.intent,fulfilledBy:action === 'webhook' ? 'webhook' as const : 'return' as const,
    }),
  }},{returnDocument:'after'});
  if (!latest) {
    const saved = await orders(db).findOne({_id:order._id,checkout:session.id});
    if (!saved) throw Error('Unknown order');
    return {status:saved.status};
  }
  return state;
}
