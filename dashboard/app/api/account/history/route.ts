import { NextRequest } from 'next/server';
import { getDb } from '@/lib/mongodb';
import { error, privateHeaders } from '@/lib/mcp/access';
import { accountRequest, accounts, profileMarker, sessionFilter } from '@/lib/user';
import { historyListings } from '@/lib/purchase-quality';

export async function POST(req: NextRequest) {
  if (!accountRequest(req)) return error(403, 'Invalid origin');
  const db = getDb();
  if (!db) return error(503, 'Unavailable');
  const active = sessionFilter(req.cookies);
  const { id, shared } = (await req.json().catch(() => null)) ?? {};
  if (typeof id !== 'string' || !/^[a-f0-9]{24}$/.test(id)) return error(400, 'Invalid listing.');
  const done = () => new Response(null, { status: 204, headers: privateHeaders });
  if (!active || req.headers.get('X-Immo-Profile') !== profileMarker(req.cookies)) {
    return error(409, 'Account changed.');
  }
  const listing = (await historyListings(db, [id])).get(id);
  if (!listing?.label) return done();
  // Check consent on the write itself. A stale tab cannot restart history.
  const recent = { $ifNull: ['$recent', []] };
  const same = { $in: ['$$view.id', listing.aliases] };
  const sharedBefore = { $max: { $map: { input: { $filter: { input: recent, as: 'view', cond: same } }, as: 'view', in: '$$view.shared_at' } } };
  await accounts(db).updateOne({ ...active, history_since: { $type: 'date' },
    ...(shared === true && { history_limit: { $exists: true } }) }, [
    { $set: { recent: { $slice: [{ $concatArrays: [
      [{ id, viewed_at: '$$NOW', shared_at: shared === true ? '$$NOW' : { $ifNull: [sharedBefore, '$$REMOVE'] } }],
      { $filter: { input: recent, as: 'view', cond: { $not: [same] } } },
    ] }, { $ifNull: ['$history_limit', 20] }] } } },
  ]);
  return done();
}
