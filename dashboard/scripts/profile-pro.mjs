// Offline only. Bind to the verified Google subject already in web_accounts.
import { randomBytes } from 'node:crypto';
import { MongoClient } from 'mongodb';
import { mongoTls } from '../lib/mongo-tls.cjs';

async function main() {
  const [action, account_id, ...extra] = process.argv.slice(2);
  if (!['grant', 'suspend', 'allow-derstandard', 'deny-derstandard'].includes(action) || extra.length || !/^acct_[a-f0-9]{64}$/.test(account_id)
      || !process.env.MONGODB_URI) {
    console.error('Set MONGODB_URI and pass grant, suspend, allow-derstandard or deny-derstandard followed by the web_accounts ID.');
    process.exitCode = 1;
    return;
  }
  const client = new MongoClient(process.env.MONGODB_URI, { serverSelectionTimeoutMS: 8000, ...mongoTls() });
  try {
    const db = client.db('immo');
    const seats = db.collection('mcp_seats');
    // Checkout uses positive integers. A different account cannot overwrite
    // this grant or inherit the existing reservation, alerts or MCP key.
    const target = { _id: 0, account_id };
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
      await seats.updateOne(target, {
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
  console.error(error.code === 11000 ? 'The complimentary seat belongs to another profile.'
    : 'Profile Pro operation failed. Check the target account and database.');
  process.exitCode = 1;
});
