import { NextRequest, NextResponse } from 'next/server';
import { getDb } from '@/lib/mongodb';
import { getOrCreateUserId, setUserCookie } from '@/lib/user';
import { alertReservation } from '@/lib/mcp/alert-access';
import { privateHeaders } from '@/lib/mcp/access';

export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  const db = getDb();
  if (!db) return NextResponse.json({ error: 'Database unavailable' }, { status: 503 });
  const userId = getOrCreateUserId(req);
  try {
    const [pro, count] = await Promise.all([
      alertReservation(db, req),
      db.collection('saved_searches').countDocuments({ user_id: userId }),
    ]);
    const res = NextResponse.json({
      is_pro: Boolean(pro),
      saved_search_count: count,
      saved_search_limit: null,
    }, { headers: privateHeaders });
    setUserCookie(res, userId);
    return res;
  } catch (err) {
    console.error('[/api/me GET]', err);
    return NextResponse.json({ error: 'Database error' }, { status: 500 });
  }
}
