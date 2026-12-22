import { NextRequest, NextResponse } from 'next/server';
import { getDb } from '@/lib/mongodb';
import { mapListings } from '@/lib/map-listings';
import { freeSearch, needsPro } from '@/lib/free-listings';
import { privateHeaders } from '@/lib/mcp/access';

export async function GET(request: NextRequest) {
  try {
    const db = getDb();
    if (!db) {
      return NextResponse.json({ error: 'Database unavailable' }, { status: 503 });
    }
    const { searchParams } = new URL(request.url);
    const free = await needsPro(db, request, searchParams) ? freeSearch(searchParams) : null;
    const rows = await mapListings(db, free?.params ?? searchParams);
    const { listings, locked } = free ? free.pick(rows) : { listings: rows, locked: false };
    return NextResponse.json({ listings, total: listings.length, locked }, { headers: privateHeaders });
  } catch (err) {
    console.error('[/api/listings/map]', err);
    return NextResponse.json({ error: 'Database error' }, { status: 500 });
  }
}
