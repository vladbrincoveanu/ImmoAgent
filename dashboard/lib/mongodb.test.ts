import { expect, test } from '@jest/globals';
import { MongoClient } from 'mongodb';
import { createMongoClient } from './mongodb';

test('the dashboard uses only the supplied TLS credentials and validates the server', async () => {
  const bundle = { ca: 'issuer', cert: 'client', key: 'private', tlsInsecure: true };
  const secret = Buffer.from(JSON.stringify(bundle)).toString('base64');
  const client: MongoClient = createMongoClient('mongodb://db.example.org:443/immo', secret);
  expect(client.options).toMatchObject({ tls: true, ca: 'issuer', cert: 'client', key: 'private' });
  expect(client.options.rejectUnauthorized).not.toBe(false);
  await client.close();
  expect(() => createMongoClient('mongodb://db.example.org:443/immo', 'broken')).toThrow('MONGODB_TLS');
});
