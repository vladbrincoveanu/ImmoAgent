// Offline only. A Google profile's immutable ID is the sole grant target.
import { MongoClient } from 'mongodb';
import { mongoTls } from '../lib/mongo-tls.cjs';

async function main() {
  const [action, id, ...extra] = process.argv.slice(2);
  if (!['grant', 'revoke'].includes(action) || extra.length || !/^acct_[a-f0-9]{64}$/.test(id)
      || !process.env.MONGODB_URI) {
    console.error('Set MONGODB_URI and pass grant or revoke followed by the web_accounts ID.');
    process.exitCode = 1;
    return;
  }
  const client = new MongoClient(process.env.MONGODB_URI, { serverSelectionTimeoutMS: 8000, ...mongoTls() });
  try {
    const result = await client.db('immo').collection('web_accounts').updateOne({ _id: id },
      action === 'grant' ? { $set: { admin: true } } : { $unset: { admin: '' } });
    if (!result.matchedCount) throw new Error();
    console.log(action === 'grant' ? 'Profile admin access granted.' : 'Profile admin access revoked.');
  } finally {
    await client.close();
  }
}

main().catch(() => {
  console.error('Admin operation failed. Check the target profile and database.');
  process.exitCode = 1;
});
