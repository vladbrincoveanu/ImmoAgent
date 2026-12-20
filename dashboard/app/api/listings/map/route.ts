import { NextRequest, NextResponse } from 'next/server';
import { getDb } from '@/lib/mongodb';
import { mapListings } from '@/lib/map-listings';

export async function GET(request: NextRequest) {
  try {
    const db = getDb();
    if (!db) {
      return NextResponse.json({ error: 'Database unavailable' }, { status: 503 });
    }
    const result = await mapListings(db, new URL(request.url).searchParams);
    return NextResponse.json({ listings: result, total: result.length });
  } catch (err) {
    console.error('[/api/listings/map]', err);
    return NextResponse.json({ error: 'Database error' }, { status: 500 });
  }
}
