import { error, privateHeaders, sameOrigin } from '@/lib/mcp/access';
import { rankingPreferences } from '@/lib/ranking-preferences';
import { NextRequest, NextResponse } from 'next/server';
import { invalidatePurchasePages, isDefaultPurchasePage } from '@/lib/first-purchase-page';
import { freeSearch, needsPro } from '@/lib/free-listings';
import { getDb } from '@/lib/mongodb';
import { pendingResponse, RankingPending } from '@/lib/ranking-pending';
import { topListings } from '@/lib/top-listings';
import type { RankingPreferences } from '@/lib/purchase-ranking';
import type { Db } from 'mongodb';

async function search(db: Db, request: NextRequest, params: URLSearchParams, preferences?: RankingPreferences) {
  const free = await needsPro(db, request, params) ? freeSearch(params) : null;
  const { page } = await topListings(db, free?.params ?? params, preferences);
  return free ? free.page(page) : page;
}

export async function GET(request: NextRequest) {
  try {
    const db = getDb();
    if (!db) {
      return NextResponse.json({ error: 'Database unavailable' }, { status: 503 });
    }
    const { searchParams } = new URL(request.url);
    const page = await search(db, request, searchParams);
    const headers = searchParams.has('refresh') && isDefaultPurchasePage(searchParams)
      ? invalidatePurchasePages() : undefined;
    return NextResponse.json(page, { headers: { ...privateHeaders, ...headers } });
  } catch (err) {
    if (err instanceof RankingPending) return pendingResponse();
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
    return NextResponse.json(await search(db, request, searchParams, input.data), { headers: privateHeaders });
  } catch (err) {
    if (err instanceof RankingPending) return pendingResponse();
    return error(500, 'Could not rank these listings.');
  }
}
