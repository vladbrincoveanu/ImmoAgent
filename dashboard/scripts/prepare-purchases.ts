import { requireWalks } from '../lib/purchase-walks';
import { queueDigests } from '../lib/sale-digest';
import { MongoClient } from 'mongodb';
import { publishRankings } from '../lib/ranked-purchases';
import { publishMarketReports } from '../lib/prepared-market';
import { auditInventory } from '../lib/inventory-audit';

async function main() {
  const client = new MongoClient(process.env.MONGODB_URI!, { maxConnecting: 24 });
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
      console.log('Queued', await queueDigests(db), 'sale alerts');
    }
    // Last, so that a failure here fails the job without holding back the ranking or the alerts.
    console.log('Published market history', await publishMarketReports(db));
  } finally { await client.close(); }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
