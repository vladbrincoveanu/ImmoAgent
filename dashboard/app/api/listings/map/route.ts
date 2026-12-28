import { NextRequest, NextResponse } from 'next/server';
import { getDb } from '@/lib/mongodb';
import { mapListings } from '@/lib/map-listings';
import { freeSearch, needsPro } from '@/lib/free-listings';
import { error, privateHeaders, sameOrigin } from '@/lib/mcp/access';
import { rankingPreferences } from '@/lib/ranking-preferences';
import { pendingResponse, RankingPending } from '@/lib/ranking-pending';
import type { RankingPreferences } from '@/lib/purchase-ranking';

async function search(request: NextRequest, preferences?: RankingPreferences) {
  try {
    const db = getDb();
    if (!db) return error(503, 'Database unavailable');
    const { searchParams } = new URL(request.url);
    const free = await needsPro(db, request, searchParams) ? freeSearch(searchParams) : null;
    const { rows, more } = await mapListings(db, free?.params ?? searchParams, { preferences, limit: free ? undefined : 200 });
    const { listings, locked } = free ? free.pick(rows, more) : { listings: rows, locked: false };
    return NextResponse.json({ listings, total: listings.length, locked }, { headers: privateHeaders });
  } catch (err) {
    if (err instanceof RankingPending) return pendingResponse();
    console.error('[/api/listings/map]', err);
    return error(500, 'Database error');
  }
}

export async function GET(request: NextRequest) {
  return search(request);
}

// Personal choices and corrections never enter shareable URLs or shared pages.
export async function POST(request: NextRequest) {
  if (!sameOrigin(request)) return error(403, 'Invalid origin');
  const input = rankingPreferences.safeParse(await request.json().catch(() => null));
  return input.success ? search(request, input.data) : error(400, 'Invalid ranking preferences.');
}
