import { test as base, expect } from '@playwright/test';
import { MongoClient, type Db, type Document } from 'mongodb';
import { createHash, randomBytes } from 'node:crypto';

const uri = process.env.MONGODB_URI || 'mongodb://127.0.0.1:27017/immo';

export const test = base.extend<{ mcp: {
  db: Db; key: string; run: string;
  invoke: (name: string, args?: object) => Promise<Document>;
} }>({
  mcp: async ({ request, baseURL }, provide) => {
    base.skip(!baseURL || new URL(baseURL).hostname !== 'localhost' ||
      !/^mongodb:\/\/(127\.0\.0\.1|localhost)(:\d+)?\//.test(uri), 'local database only');
    const client = await MongoClient.connect(uri);
    const db = client.db('immo');
    const seats = db.collection('mcp_seats');
    const run = randomBytes(12).toString('hex');
    const key = 'immo_mcp_' + randomBytes(32).toString('base64url');
    try {
      await seats.insertOne({ reservation: run, state: 'active', paid_until: new Date(Date.now() + 120000),
        key_hash: createHash('sha256').update(key).digest('hex') });
      await provide({
        db, key, run,
        async invoke(name, args = {}) {
          const response = await request.post('/api/mcp', { headers: {
            Authorization: 'Bearer ' + key, Accept: 'application/json, text/event-stream',
          }, data: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } } });
          expect(response.status()).toBe(200);
          const raw = await response.text();
          return JSON.parse(raw.split('\n').find(line => line.startsWith('data:'))?.slice(5) ?? raw).result;
        },
      });
    } finally {
      await seats.deleteOne({ reservation: run });
      await client.close();
    }
  },
});
