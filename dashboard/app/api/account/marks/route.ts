import { NextRequest, NextResponse } from 'next/server';
import { getDb } from '@/lib/mongodb';
import { error, privateHeaders, sameOrigin } from '@/lib/mcp/access';
import { currentAccount, profileMarker } from '@/lib/user';
import { historyMarks } from '@/lib/purchase-quality';

export async function GET(req: NextRequest) {
  if (!sameOrigin(req)) return error(403, 'Invalid origin');
  const db = getDb();
  if (!db) return error(503, 'Unavailable');
  const account = await currentAccount(db, req.cookies, { history: true });
  if (!account || req.headers.get('X-Immo-Profile') !== profileMarker(req.cookies)) return error(409, 'Account changed.');
  return NextResponse.json(await historyMarks(db, account.recent ?? []), { headers: privateHeaders });
}
