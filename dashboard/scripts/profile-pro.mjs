// Offline only. Bind to the verified Google subject already in web_accounts.
// An email only finds that profile. The seat never depends on it, because it can change.
import { randomBytes } from 'node:crypto';
import { MongoClient } from 'mongodb';
import { mongoTls } from '../lib/mongo-tls.cjs';

async function main() {
  const [action, who, ...extra] = process.argv.slice(2);
  if (!['status', 'grant', 'suspend', 'allow-derstandard', 'deny-derstandard'].includes(action) || extra.length
      || !/^(acct_[a-f0-9]{64}|[^@\s]+@[^@\s]+)$/.test(who) || !process.env.MONGODB_URI) {
    console.error('Set MONGODB_URI and pass status, grant, suspend, allow-derstandard or deny-derstandard followed by the web_accounts ID or the Google email.');
    process.exitCode = 1;
    return;
  }
  const client = new MongoClient(process.env.MONGODB_URI, { serverSelectionTimeoutMS: 8000, ...mongoTls() });
  try {
    const db = client.db('immo');
    const seats = db.collection('mcp_seats');
    const matches = who.includes('@') ? await db.collection('web_accounts').find({ email: who },
      { projection: { _id: 1 }, collation: { locale: 'en', strength: 2 } }).limit(2).toArray() : [{ _id: who }];
    if (matches.length !== 1) throw new Error();
    const account_id = matches[0]._id;
    // Checkout uses positive integers. Every complimentary profile has its own seat
    // at or below zero, with its own reservation, alerts and MCP key.
    const target = { _id: { $lte: 0 }, account_id };
    if (action === 'status') {
      const seat = await seats.findOne(target, { projection: { state: 1, paid_until: 1, key_hash: 1 } });
      const active = seat?.state === 'active' && seat.paid_until > new Date();
      console.log(`Profile Pro is ${active ? 'active' : seat ? 'suspended' : 'not granted'}. MCP key: ${seat?.key_hash ? 'yes' : 'no'}.`);
      return;
    }
    if (action === 'allow-derstandard' || action === 'deny-derstandard') {
      const allow = action === 'allow-derstandard';
      const result = await seats.updateOne(
        { ...target, ...(allow && { state: 'active', paid_until: { $gt: new Date() } }) },
        allow ? { $set: { derstandard_account_id: account_id } } : { $unset: { derstandard_account_id: '' } },
      );
      if (!result.matchedCount) throw new Error();
      console.log(`DER STANDARD access ${allow ? 'enabled' : 'disabled'} for this profile's MCP key.`);
      return;
    }
    if (action === 'suspend') {
      const result = await seats.updateOne(target, {
        $set: { state: 'suspended' }, $unset: { key_hash: '', market_sessions: '' },
      });
      if (!result.matchedCount) throw new Error();
      console.log('Profile Pro suspended and its MCP key revoked.');
      return;
    }
    await client.withSession(session => session.withTransaction(async () => {
      const profile = await db.collection('web_accounts').updateOne({ _id: account_id },
        { $inc: { search_revision: 1 } }, { session });
      if (!profile.matchedCount) throw new Error();
      const held = await seats.findOne(target, { session, projection: { _id: 1 } });
      const [lowest] = held ? [] : await seats.find({ _id: { $lte: 0 } }, { session, projection: { _id: 1 } }).sort({ _id: 1 }).limit(1).toArray();
      await seats.updateOne({ _id: held?._id ?? (lowest ? lowest._id - 1 : 0), account_id }, {
        $setOnInsert: { reservation: randomBytes(32).toString('base64url'), created_at: new Date(), source: 'complimentary' },
        // Both the dashboard and the alert workers use paid_until as the
        // access cutoff. This grant stays active until explicitly suspended.
        $set: { state: 'active', paid_until: new Date('9999-01-01T00:00:00Z') },
      }, { session, upsert: true });
    }));
    console.log('Profile Pro is active.');
  } finally {
    await client.close();
  }
}

main().catch(error => {
  console.error(error.code === 11000 ? 'Another grant took this seat at the same moment. Run the command again.'
    : 'Profile Pro operation failed. Check the target account and database.');
  process.exitCode = 1;
});
