import { MongoClient, ObjectId, Db } from 'mongodb';
import { mongoTls } from './mongo-tls.cjs';

const MONGODB_URI = process.env.MONGODB_URI;

let cached: { client: MongoClient; db: Db } | null = null;

function getClient(): { client: MongoClient; db: Db } | null {
  if (!MONGODB_URI) {
    return null;
  }
  if (!cached) {
    // The driver opens two connections at a time by default. A citywide search on a new
    // server needs up to 24, and each takes several round trips to the database.
    // A lost connection can go silent. The connect limit also applies to the health check, which runs every ten
    // seconds and replaces all connections when it gets no answer. The default of 30 seconds kept pages waiting.
    const client = new MongoClient(MONGODB_URI, { maxConnecting: 24, connectTimeoutMS: 10_000, ...mongoTls() });
    cached = { client, db: client.db('immo') };
  }
  return cached;
}

export function getDb(): Db | null {
  return getClient()?.db ?? null;
}

export { ObjectId };
