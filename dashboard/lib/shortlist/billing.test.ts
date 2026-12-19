import type Stripe from 'stripe';
import { checkoutParams, verify, billingReady } from './billing';
import { enabled, localTest } from './config';
import type { Order } from './orders';

const order = {_id:'example',checkout:'cs_test_456',created:new Date(),cents:499} as Order;
const metadata = {immo_shortlist:order._id};
const intent = {id:'pi_test',livemode:false,status:'succeeded',amount_received:499,currency:'eur',metadata};
const session = {object:'checkout.session',id:order.checkout,livemode:false,mode:'payment',subscription:null,
  metadata,client_reference_id:order._id,currency:'eur',amount_total:499,status:'complete',
  payment_status:'paid',payment_intent:intent} as unknown as Stripe.Checkout.Session;

test('one EUR test payment with the reviewed amount and no recurring plan',()=>{
  expect(checkoutParams(order,'http://127.0.0.1:3109')).toMatchObject({
    mode:'payment',client_reference_id:order._id,metadata,payment_intent_data:{metadata},
    line_items:[{quantity:1,price_data:{currency:'eur',unit_amount:499}}],
  });
  expect(verify(order,session)).toEqual({status:'paid',intent:'pi_test'});
});

test('unpaid, expired and invalid redirects cannot grant access',()=>{
  const open = {...session,status:'open',payment_status:'unpaid',payment_intent:null} as Stripe.Checkout.Session;
  expect(verify(order,{...open,url:'https://checkout.stripe.com/c/pay/cs_test_456'}).status).toBe('pending');
  expect(verify(order,{...open,status:'expired'}).status).toBe('expired');
  expect(()=>verify(order,{...open,url:'https://example.org/c/pay/cs_test_456'})).toThrow();
});

test.each([{livemode:true},{id:'cs_live_456'},{id:'cs_test_123'},{mode:'subscription'},{subscription:'sub_1'},
  {client_reference_id:'other'},{metadata:{}},{currency:'usd'},{amount_total:498},{payment_status:'unpaid'},
  {payment_intent:'pi_test'},{payment_intent:{...intent,livemode:true}},{payment_intent:{...intent,amount_received:0}},
  {payment_intent:{...intent,status:'processing'}},{payment_intent:{...intent,metadata:{immo_shortlist:'other'}}}])(
  'refuses a mismatch in Checkout or its payment intent %j',change=>{
    expect(()=>verify(order,{...session,...change} as Stripe.Checkout.Session)).toThrow();
  });

test('the local Google callback can use sandbox checkout without a test profile or any other host',()=>{
  const env = process.env;
  try {
    process.env = {...env,VERCEL:undefined,VERCEL_ENV:undefined,SHORTLISTS:'test',SHORTLIST_LOCAL:'google',
      MONGODB_URI:'mongodb://127.0.0.1:27139/immo?replicaSet=shortlist',SHORTLIST_WEBHOOK_SECRET:'whsec_fake',
      SHORTLIST_STRIPE_SECRET_KEY:''};
    expect(billingReady('localhost:3110')).toBe(true);
    for (const host of ['localhost:3110','127.0.0.1:3109','localhost:3109']) expect(localTest(host)).toBe(false);
    expect(billingReady('127.0.0.1:3109')).toBe(false);
    expect(billingReady('localhost:3109')).toBe(false);
  } finally { process.env = env; }
});

test('production, live keys, arbitrary hosts and nonlocal databases cannot use test login or the CLI',()=>{
  const env = process.env;
  const host = '127.0.0.1:3109';
  try {
    process.env = {...env,VERCEL:undefined,VERCEL_ENV:undefined,SHORTLISTS:'test',SHORTLIST_LOCAL:'1',
      MONGODB_URI:'mongodb://127.0.0.1:27139/immo?replicaSet=shortlist',SHORTLIST_WEBHOOK_SECRET:'whsec_fake'};
    expect(localTest(host)).toBe(true);
    expect(localTest('example.org')).toBe(false);
    process.env.MONGODB_URI = 'mongodb://db.example.org/immo';
    expect(localTest(host)).toBe(false);
    process.env.SHORTLIST_STRIPE_SECRET_KEY = 'sk_live_fake';
    expect(billingReady(host)).toBe(false);
    process.env.VERCEL_ENV = 'production';
    expect(enabled()).toBe(false);
  } finally { process.env = env; }
});
