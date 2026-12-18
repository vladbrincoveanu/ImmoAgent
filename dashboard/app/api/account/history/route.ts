import { NextRequest } from 'next/server';
import { getDb, ObjectId } from '@/lib/mongodb';
import { error, privateHeaders } from '@/lib/mcp/access';
import { accountRequest, accounts, profileMarker, sessionFilter } from '@/lib/user';
import { currentListing } from '@/lib/purchase-quality';

export async function POST(req: NextRequest) {
  if (!accountRequest(req)) return error(403, 'Invalid origin');
  const db = getDb();
  if (!db) return error(503, 'Unavailable');
  const active = sessionFilter(req.cookies);
  const id = (await req.json().catch(() => null))?.id;
  if (typeof id !== 'string' || !/^[a-f0-9]{24}$/.test(id)) return error(400, 'Invalid listing.');
  const done = () => new Response(null, { status: 204, headers: privateHeaders });
  if (!active || req.headers.get('X-Immo-Profile') !== profileMarker(req.cookies)) {
    return error(409, 'Account changed.');
  }
  const listing = await db.collection('listings').findOne({ _id: new ObjectId(id), ...currentListing() },
    { projection: { _id: 1 } });
  if (!listing) return done();
  // Check consent on the write itself. A stale tab cannot restart history.
  await accounts(db).updateOne({ ...active, history_since: { $type: 'date' } }, [
    { $set: { recent: { $slice: [{ $concatArrays: [
      [{ id, viewed_at: '$$NOW' }],
      { $filter: { input: { $ifNull: ['$recent', []] }, as: 'view', cond: { $ne: ['$$view.id', id] } } },
    ] }, 20] } } },
  ]);
  return done();
}
