import { test } from '@playwright/test';
import { MongoClient } from 'mongodb';
import { createHash, randomBytes } from 'node:crypto';

/** Signs the page and the request fixture in to a Pro seat, as entering a management key does. */
export const proTest = test.extend({
  storageState: async ({ baseURL }, use) => {
    // The Playwright config only allows a database on this machine.
    const client = await MongoClient.connect(process.env.MONGODB_URI || 'mongodb://127.0.0.1:27017/immo');
    const seats = client.db('immo').collection('mcp_seats');
    const value = randomBytes(32).toString('base64url');
    const expires = new Date(Date.now() + 600_000);
    const { insertedId } = await seats.insertOne({
      reservation: randomBytes(12).toString('hex'), state: 'active', paid_until: expires,
      alert_sessions: [{ digest: createHash('sha256').update(value).digest('hex'), expires }],
    });
    try {
      await use({ origins: [], cookies: [{ name: 'immo_alerts', value, domain: new URL(baseURL!).hostname, path: '/',
        expires: expires.getTime() / 1000, httpOnly: true, secure: false, sameSite: 'Lax' }] });
    } finally {
      await seats.deleteOne({ _id: insertedId });
      await client.close();
    }
  },
});
