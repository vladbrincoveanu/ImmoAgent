// Shared by Next.js, ts-node workers and standalone Node operator scripts.
/** @returns {import('mongodb').MongoClientOptions} */
exports.mongoTls = function mongoTls(secret = process.env.MONGODB_TLS) {
  if (!secret) return {};
  try {
    const { ca, cert, key } = JSON.parse(Buffer.from(secret, 'base64').toString('utf8'));
    if (![ca, cert, key].every(value => typeof value === 'string' && value)) throw new Error();
    return { tls: true, ca, cert, key };
  } catch {
    throw new Error('Invalid MONGODB_TLS');
  }
};
