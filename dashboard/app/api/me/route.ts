import { NextRequest, NextResponse } from 'next/server';
import { getDb } from '@/lib/mongodb';
import { searchOwner } from '@/lib/saved-searches';
import { membership } from '@/lib/mcp/alert-access';
import { error, privateHeaders, sameOrigin } from '@/lib/mcp/access';

export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  if (!sameOrigin(req)) return error(403, 'Invalid origin');
  const db = getDb();
  if (!db) return NextResponse.json({ error: 'Database unavailable' }, { status: 503 });
  try {
    const { id: userId, account } = await searchOwner(db, req);
    const [pro, count] = await Promise.all([
      membership(db, req.cookies, account),
      userId ? db.collection('saved_searches').countDocuments({ user_id: userId }) : 0,
    ]);
    return NextResponse.json({
      is_pro: Boolean(pro),
      saved_search_count: count,
      saved_search_limit: null,
    }, { headers: privateHeaders });
  } catch (err) {
    console.error('[/api/me GET]', err);
    return NextResponse.json({ error: 'Database error' }, { status: 500 });
  }
}
