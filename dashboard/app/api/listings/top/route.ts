import { error, privateHeaders, sameOrigin } from '@/lib/mcp/access';
import { rankingPreferences } from '@/lib/ranking-preferences';
import { NextRequest, NextResponse } from 'next/server';
import { invalidatePurchasePages, isDefaultPurchasePage } from '@/lib/first-purchase-page';
import { getDb } from '@/lib/mongodb';
import { topListings } from '@/lib/top-listings';

export async function GET(request: NextRequest) {
  try {
    const db = getDb();
    if (!db) {
      return NextResponse.json({ error: 'Database unavailable' }, { status: 503 });
    }
    const { searchParams } = new URL(request.url);
    const { page } = await topListings(db, searchParams);
    const headers = searchParams.has('refresh') && isDefaultPurchasePage(searchParams)
      ? invalidatePurchasePages() : undefined;
    return NextResponse.json(page, { headers });
  } catch (err) {
    console.error('[/api/listings/top]', err);
    return NextResponse.json({ error: 'Database error' }, { status: 500 });
  }
}

// Personal choices and corrections never enter shareable URLs or shared pages.
export async function POST(request: NextRequest) {
  if (!sameOrigin(request)) return error(403, 'Invalid origin');
  const db = getDb();
  if (!db) return error(503, 'Database unavailable');
  const input = rankingPreferences.safeParse(await request.json().catch(() => null));
  if (!input.success) return error(400, 'Invalid ranking preferences.');
  const { searchParams } = new URL(request.url);
  searchParams.set('ranking', 'location');
  try {
    const { page } = await topListings(db, searchParams, input.data);
    return NextResponse.json(page, { headers: privateHeaders });
  } catch {
    return error(500, 'Could not rank these listings.');
  }
}
