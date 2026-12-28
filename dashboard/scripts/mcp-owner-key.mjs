// Operator-only provisioning. The raw read key is emitted once to a pipe.
import { createHash, randomBytes } from 'node:crypto';
import { MongoClient } from 'mongodb';
import { mongoTls } from '../lib/mongo-tls.cjs';

class UsageError extends Error {}

async function main() {
  const [action, flag, ...rest] = process.argv.slice(2);
  const issue = action === 'create' || action === 'rotate';
  if ((!issue && action !== 'revoke') || rest.length ||
      (issue ? flag !== '--stdout' || process.stdout.isTTY : flag !== undefined)) {
    throw new UsageError('Pipe create --stdout or rotate --stdout to a secret store, or use revoke.');
  }
  if (!process.env.MONGODB_URI) throw new UsageError('Set MONGODB_URI for the target installation.');

  const client = new MongoClient(process.env.MONGODB_URI, { serverSelectionTimeoutMS: 8000, ...mongoTls() });
  try {
    const keys = client.db('immo').collection('mcp_owner_keys');
    const id = { _id: 'owner' };
    if (action === 'revoke') {
      const { deletedCount } = await keys.deleteOne(id);
      console.error(deletedCount ? 'Owner key revoked.' : 'No owner key configured.');
      return;
    }

    const secret = 'immo_mcp_owner_' + randomBytes(32).toString('base64url');
    const record = { ...id, key_hash: createHash('sha256').update(secret).digest('hex'), created_at: new Date() };
    if (action === 'create') {
      // The fixed primary key makes a second create fail without rotating.
      await keys.insertOne(record);
    } else {
      const { matchedCount } = await keys.replaceOne(id, record);
      if (!matchedCount) throw new UsageError('No owner key to rotate. Use create first.');
    }
    process.stdout.write(secret);
  } finally {
    await client.close();
  }
}

main().catch(error => {
  // Never include a connection string or an issued key in diagnostic output.
  console.error(error.code === 11000 ? 'Owner key already exists. Use rotate to replace it.'
    : error instanceof UsageError ? error.message : 'Owner key operation failed.');
  process.exitCode = 1;
});
