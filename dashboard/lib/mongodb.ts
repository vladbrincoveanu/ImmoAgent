import { MongoClient, ObjectId, Db } from 'mongodb';

const MONGODB_URI = process.env.MONGODB_URI;

let cached: { client: MongoClient; db: Db } | null = null;

export function createMongoClient(uri: string, secret = process.env.MONGODB_TLS): MongoClient {
  if (!secret) return new MongoClient(uri, { maxConnecting: 24 });

  let ca, cert, key;
  try {
    ({ ca, cert, key } = JSON.parse(Buffer.from(secret, 'base64').toString('utf8')));
    if (![ca, cert, key].every(value => typeof value === 'string' && value)) throw new Error();
  } catch {
    throw new Error('Invalid MONGODB_TLS');
  }
  return new MongoClient(uri, { maxConnecting: 24, tls: true, ca, cert, key });
}

function getClient(): { client: MongoClient; db: Db } | null {
  if (!MONGODB_URI) {
    return null;
  }
  if (!cached) {
    // The driver opens two connections at a time by default. A citywide search on a new
    // server needs up to 24, and each takes several round trips to the database.
    const client = createMongoClient(MONGODB_URI);
    cached = { client, db: client.db('immo') };
  }
  return cached;
}

export function getDb(): Db | null {
  return getClient()?.db ?? null;
}

export { ObjectId };
