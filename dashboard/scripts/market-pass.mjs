// Operator only. Pipe the key to a private file or secret store.
import { createHash, randomBytes } from 'node:crypto';
import { MongoClient } from 'mongodb';
import { mongoTls } from '../lib/mongo-tls.cjs';

async function issue() {
  if (!process.env.MONGODB_URI || process.argv.length !== 3 ||
      process.argv[2] !== '--stdout' || process.stdout.isTTY) {
    console.error('Set MONGODB_URI and pipe --stdout to a secret store.');
    process.exitCode = 1;
    return;
  }
  const client = new MongoClient(process.env.MONGODB_URI, { serverSelectionTimeoutMS: 8000, ...mongoTls() });
  try {
    const passes = client.db('immo').collection('market_passes');
    await passes.createIndex({ expires_at: 1 }, { expireAfterSeconds: 0 });
    const key = 'immo_market_' + randomBytes(32).toString('base64url');
    const now = new Date();
    await passes.insertOne({
      _id: createHash('sha256').update(key).digest('hex'),
      created_at: now, expires_at: new Date(now.getTime() + 7 * 86400000),
    });
    process.stdout.write(key);
  } finally {
    await client.close();
  }
}

issue().catch(() => {
  console.error('Could not issue the Market key.');
  process.exitCode = 1;
});
