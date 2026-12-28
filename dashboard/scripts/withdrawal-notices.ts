import { MongoClient } from 'mongodb';
import { mongoTls } from '../lib/mongo-tls.cjs';
import { z } from 'zod';
import { stripe } from '../lib/mcp/billing';
import { buyerMail } from '../lib/buyer-mail';
import { withdrawalNotice } from '../lib/withdrawal';
import { proName } from '../lib/site';
import { operator } from '../lib/operator';

async function main() {
  const mongo = new MongoClient(process.env.MONGODB_URI!, mongoTls());
  try {
    const seats = mongo.db('immo').collection('mcp_seats');
    const due = { state: 'active', paid_until: { $gt: new Date() }, subscription: { $type: 'string' as const },
      withdrawal_notice: { $exists: false }, withdrawal_notice_sent: { $exists: false }, notice_in_contract: { $ne: true } };
    console.log('Subscriptions awaiting notice', await seats.countDocuments(due));
    if (!process.argv.includes('--send')) return;
    const client = stripe();
    if (!operator() || !client) throw new Error('Stripe and operator details required');
    for await (const seat of seats.find(due)) {
      const customer = await client.customers.retrieve(seat.customer);
      if (customer.deleted) throw new Error('Customer unavailable');
      const to = z.string().email().parse(customer.email);
      await seats.updateOne({ ...due, _id: seat._id, subscription: seat.subscription },
        { $set: { withdrawal_notice: buyerMail(to, proName + ' · Widerrufsbelehrung', withdrawalNotice()) } });
    }
  } finally { await mongo.close(); }
}
main().catch(() => { console.error('Notice run incomplete'); process.exitCode = 1; });
