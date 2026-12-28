import { expect, test } from '@jest/globals';
import { MongoClient } from 'mongodb';
import { mongoTls } from './mongo-tls.cjs';

test('the dashboard uses only the supplied TLS credentials and validates the server', async () => {
  const bundle = { ca: 'issuer', cert: 'client', key: 'private', tlsInsecure: true };
  const secret = Buffer.from(JSON.stringify(bundle)).toString('base64');
  const client = new MongoClient('mongodb://db.example.org:443/immo', mongoTls(secret));
  expect(client.options).toMatchObject({ tls: true, ca: 'issuer', cert: 'client', key: 'private' });
  expect(client.options.rejectUnauthorized).not.toBe(false);
  await client.close();
  expect(() => mongoTls('broken')).toThrow('MONGODB_TLS');
});
