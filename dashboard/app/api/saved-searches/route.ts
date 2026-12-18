import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { getDb, ObjectId } from '@/lib/mongodb';
import { error, privateHeaders, sameOrigin } from '@/lib/mcp/access';
import { cookieOptions, guestCookie, newGuestId } from '@/lib/user';
import { addToAccount, savedSearches, searchOwner, searchParams } from '@/lib/saved-searches';

export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  if (!sameOrigin(req)) return error(403, 'Invalid origin');
  const db = getDb();
  if (!db) return error(503, 'Database unavailable');
  try {
    // Only a save creates an ID. A late initial GET must never replace that cookie.
    const { id, changed } = await searchOwner(db, req);
    if (changed) return error(409, 'Account changed. Reload this page.');
    return NextResponse.json({ items: id ? await savedSearches(db, id) : [] }, { headers: privateHeaders });
  } catch {
    return error(500, 'Database error');
  }
}

const input = z.object({
  name: z.string().trim().min(1).default('Untitled search'),
  params: z.record(z.string(), z.string().max(512)).default({}),
});

export async function POST(req: NextRequest) {
  if (!sameOrigin(req)) return error(403, 'Invalid origin');
  const db = getDb();
  if (!db) return error(503, 'Database unavailable');
  const body = input.safeParse(await req.json().catch(() => null));
  if (!body.success) return error(400, 'Invalid search');
  try {
    const { id, account, changed } = await searchOwner(db, req);
    if (changed) return error(409, 'Account changed. Reload this page.');
    const user_id = id ?? newGuestId();
    const params = searchParams(body.data.params);
    const doc = { _id: new ObjectId(), user_id, name: body.data.name.slice(0, 80), params, created_at: new Date() };
    const searches = db.collection('saved_searches');
    if (account) {
      if (!await addToAccount(db, req, account._id, session => searches.insertOne(doc, { session }))) {
        return error(401, 'Please sign in again.');
      }
    } else await searches.insertOne(doc);
    const res = NextResponse.json({
      _id: doc._id.toString(), name: doc.name, params, created_at: doc.created_at,
    }, { status: 201, headers: privateHeaders });
    if (!account) res.cookies.set(guestCookie, user_id, cookieOptions(req, 365 * 86400));
    return res;
  } catch {
    return error(500, 'Database error');
  }
}

export async function DELETE(req: NextRequest) {
  if (!sameOrigin(req)) return error(403, 'Invalid origin');
  const db = getDb();
  if (!db) return error(503, 'Database unavailable');
  const id = req.nextUrl.searchParams.get('id');
  if (!id || !ObjectId.isValid(id)) return error(400, 'Invalid id');
  try {
    const { id: user_id, changed } = await searchOwner(db, req);
    if (changed) return error(409, 'Account changed. Reload this page.');
    const result = user_id && await db.collection('saved_searches').deleteOne({ _id: new ObjectId(id), user_id });
    return NextResponse.json({ deleted: result ? result.deletedCount : 0 }, { headers: privateHeaders });
  } catch {
    return error(500, 'Database error');
  }
}
