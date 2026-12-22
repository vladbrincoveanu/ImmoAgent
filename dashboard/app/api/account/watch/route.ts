import { NextRequest } from 'next/server';
import { getDb, ObjectId } from '@/lib/mongodb';
import { error, privateHeaders } from '@/lib/mcp/access';
import { membership } from '@/lib/mcp/alert-access';
import { freeWatches, proWatches } from '@/lib/site';
import { accountRequest, accounts, currentAccount, profileMarker, sessionFilter } from '@/lib/user';

export async function POST(req: NextRequest) {
  if (!accountRequest(req)) return error(400, 'Invalid origin');
  const db = getDb();
  if (!db) return error(503, 'Unavailable');
  const { id, watch } = (await req.json().catch(() => null)) ?? {};
  if (typeof id !== 'string' || !/^[a-f0-9]{24}$/.test(id) || typeof watch !== 'boolean') return error(400, 'Invalid listing.');
  const active = sessionFilter(req.cookies);
  const account = active && await currentAccount(db, req.cookies);
  if (!account || req.headers.get('X-Immo-Profile') !== profileMarker(req.cookies)) return error(409, 'Account changed.');
  const owner = { _id: account._id, ...active };
  const done = () => new Response(null, { status: 204, headers: privateHeaders });
  if (!watch) {
    await accounts(db).updateOne(owner, { $pull: { watching: { id } } });
    return done();
  }
  const listing = await db.collection('listings').findOne({ _id: new ObjectId(id), listing_status: { $ne: 'taken' },
    url_is_valid: { $ne: false } }, { projection: { price_total: 1 } });
  if (!listing) return error(404, 'This listing is no longer available.');
  // shortcut: the limit applies when a watch is added, so homes picked during Pro stay watched after it ends.
  const limit = await membership(db, req.cookies, account) ? proWatches : freeWatches;
  const added = await accounts(db).updateOne({ ...owner, 'watching.id': { $ne: id }, [`watching.${limit - 1}`]: { $exists: false } },
    { $push: { watching: { id, price: listing.price_total ?? null, since: new Date() } } });
  if (added.matchedCount || await accounts(db).findOne({ ...owner, 'watching.id': id }, { projection: { _id: 1 } })) return done();
  return error(403, 'Watch limit reached.');
}
