// Load a fresh search_coops export into the isolated local dashboard database.
// Read public listing details from Immo-Wien. No production database credentials.
import { readFileSync } from 'node:fs';
import { MongoClient, ObjectId } from 'mongodb';
import assert from 'node:assert/strict';

if (!process.argv[2]) throw Error('Supply a JSON array of search_coops result pages or listing IDs.');
const pages = JSON.parse(readFileSync(process.argv[2],'utf8'));
const items = pages.flatMap(page => page.listings ?? [page]);
const ids = items.map(i => typeof i === 'string' ? i : i.id ?? i.listing?.split('/').pop());
assert.ok(ids.length > 0 && ids.length <= 500 && ids.every(id=>/^[a-f0-9]{24}$/.test(id)));
assert.equal(new Set(ids).size,ids.length,'Listing IDs changed during pagination. Fetch fresh pages.');
const fields = ['url','title','address','bautraeger','builder_url','bezirk','price_total','own_funds',
  'monthly_rent_eur','area_m2','rooms','is_genossenschaft','coop_kind','coop_source','buyable',
  'image_url','transfer_status','special_features','processed_at','listing_status','url_is_valid'];
const queue = [...ids];
const loaded = [];
async function worker() {
  for (let id = queue.shift(); id; id = queue.shift()) {
    const response = await fetch('https://immo-wien.xyz/api/listings/'+id,{
      signal:AbortSignal.timeout(15000),redirect:'error',cache:'no-store',
    });
    if (!response.ok) throw Error('Listing unavailable. Refresh search_coops first.');
    const row = await response.json();
    assert.ok(row._id === id && row.is_genossenschaft && row.listing_status !== 'taken' &&
      row.url_is_valid !== false && row.transfer_status !== 'reserved' && row.rooms >= 2 &&
      (row.coop_kind === 'private_transfer' || row.buyable === false));
    const input = items[ids.indexOf(id)];
    if (typeof input === 'object') {
      const transfer = row.coop_kind === 'private_transfer';
      assert.deepEqual([row.bezirk,row.rooms,row.area_m2,transfer ? row.monthly_rent_eur : row.price_total,row.own_funds],
        [input.district,input.rooms,input.area_m2 ?? input.area,input.monthly_rent_eur ?? input.rent ?? null,
          input.contribution_eur ?? input.contribution ?? null], 'Listing changed. Refresh search_coops.');
    }
    loaded.push({_id:new ObjectId(id),shortlist_import:true,
      ...Object.fromEntries(fields.filter(key=>Object.hasOwn(row,key)).map(key=>[key,row[key]]))});
  }
}
await Promise.all(Array.from({length:3},worker));
const client = new MongoClient('mongodb://127.0.0.1:27139/immo?replicaSet=shortlist',{serverSelectionTimeoutMS:3000});
try {
  const db = client.db();
  const hello = await db.command({hello:1});
  assert.equal(hello.setName,'shortlist');
  assert.deepEqual(hello.hosts,['127.0.0.1:27139']);
  const listings = db.collection('listings');
  await client.withSession(session=>session.withTransaction(async()=>{
    await listings.bulkWrite(loaded.map(row=>({replaceOne:{filter:{_id:row._id},replacement:row,upsert:true}})),{session});
    // Hide only previous local imports that have disappeared from the new search.
    await listings.updateMany({shortlist_import:true,_id:{$nin:loaded.map(r=>r._id)}},{$set:{listing_status:'taken'}},{session});
  }));
  console.log('Verified and loaded',loaded.length,'Immo-Wien co-op ads into local MongoDB.');
} finally { await client.close(); }
