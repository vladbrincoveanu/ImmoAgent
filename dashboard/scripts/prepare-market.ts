import { MongoClient } from 'mongodb';
import { publishMarketReports } from '../lib/prepared-market';

async function main() {
  const client = new MongoClient(process.env.MONGODB_URI!, { maxConnecting: 24 });
  try {
    console.log('Published market history', await publishMarketReports(client.db('immo')));
  } finally { await client.close(); }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
