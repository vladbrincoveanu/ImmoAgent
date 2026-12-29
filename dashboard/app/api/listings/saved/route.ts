import { NextRequest, NextResponse } from 'next/server';
import { getDb } from '@/lib/mongodb';
import { savedHomes } from '@/lib/listing-response';
import { savedBatch } from '@/lib/site';
import { validateObjectId } from '@/lib/validators';

/** The homes on a shortlist, by ID. Null means the ad is gone. A home that couldn't be read is left out. */
export async function GET(req: NextRequest) {
  const ids = [...new Set((req.nextUrl.searchParams.get('ids') ?? '').split(','))];
  if (ids.length > savedBatch || !ids.every(validateObjectId)) {
    return NextResponse.json({ error: 'Invalid listing IDs', field: 'ids' }, { status: 400 });
  }
  const db = getDb();
  if (!db) return NextResponse.json({ error: 'Database unavailable' }, { status: 503 });
  try {
    return NextResponse.json({ homes: await savedHomes(db, ids) });
  } catch (err) {
    console.error('[/api/listings/saved]', err);
    return NextResponse.json({ error: 'Database error' }, { status: 500 });
  }
}
