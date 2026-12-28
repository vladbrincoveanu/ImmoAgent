import { requireWalks } from '../lib/purchase-walks';
import { queueDigests } from '../lib/sale-digest';
import { MongoClient } from 'mongodb';
import { mongoTls } from '../lib/mongo-tls.cjs';
import { publishRankings } from '../lib/ranked-purchases';
import { auditInventory } from '../lib/inventory-audit';
import { publishMarketReport } from '../lib/market-report';

async function main() {
  const client = new MongoClient(process.env.MONGODB_URI!, { maxConnecting: 24, ...mongoTls() });
  try {
    const db = client.db('immo');
    const report = await auditInventory(db);
    console.table(report);
    if (!process.argv.includes('--publish')) return;
    await db.collection('purchase_inventory_reports').insertOne({ created: new Date(), report });
    requireWalks();
    console.log('Published', await publishRankings(db), 'purchase observations');
    if (process.argv.includes('--alerts')) {
      process.env.PREPARED_PURCHASES = '1';
      try {
        console.log('Queued', await queueDigests(db), 'sale alerts');
      } catch (error) {
        // A digest failure must fail the job without suppressing the city report.
        console.error(error);
        process.exitCode = 1;
      }
    }
    console.log('Published Market report covering', await publishMarketReport(db), 'ads');
  } finally { await client.close(); }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
