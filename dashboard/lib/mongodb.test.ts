import { expect, test } from '@jest/globals';

test('asks for compressed replies, as the database link is slow', async () => {
  process.env.MONGODB_URI = 'mongodb://127.0.0.1:27017/immo';
  const { getDb } = await import('./mongodb');
  expect(getDb()!.client.options.compressors).toEqual(['zlib']);
});
