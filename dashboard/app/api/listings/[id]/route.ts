import { NextRequest, NextResponse } from 'next/server';
import { getDb, ObjectId } from '@/lib/mongodb';
import { currentListingById } from '@/lib/purchase-quality';
import { validateObjectId } from '@/lib/validators';
import { buyerProfile } from '@/lib/profile';
import { listingResponse } from '@/lib/listing-response';

export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  const validId = validateObjectId(id);
  if (!validId) {
    return NextResponse.json({ error: 'Invalid listing ID', field: 'id' }, { status: 400 });
  }

  try {
    const db = getDb();
    if (!db) {
      return NextResponse.json({ error: 'Database unavailable' }, { status: 503 });
    }
    const raw = await currentListingById(db, new ObjectId(validId));

    if (!raw) {
      return NextResponse.json({ error: 'Not found' }, { status: 404 });
    }

    // Per-profile score override (?profile=...)
    const { searchParams } = new URL(req.url);
    return NextResponse.json(await listingResponse(db, raw, buyerProfile(searchParams.get('profile')).key));
  } catch (err) {
    console.error('[/api/listings/[id]]', err);
    return NextResponse.json({ error: 'Database error' }, { status: 500 });
  }
}
