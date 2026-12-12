import { NextRequest, NextResponse } from 'next/server';
import { currentListing, sourceAvailable } from '@/lib/purchase-quality';
import { getDb, ObjectId } from '@/lib/mongodb';

async function checkUrl(url: string): Promise<boolean | null> {
  try {
    const res = await fetch(url, { method: 'HEAD', redirect: 'follow', signal: AbortSignal.timeout(8000) });
    return sourceAvailable(res);
  } catch {
    return null;
  }
}

export async function POST(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await params;
    const db = getDb();
    if (!db) {
      return NextResponse.json({ error: 'Database unavailable' }, { status: 503 });
    }
    const listing = await db.collection('listings').findOne({
      _id: new ObjectId(id), ...currentListing(),
    });

    if (!listing) {
      return NextResponse.json({ error: 'Not found' }, { status: 404 });
    }

    const isValid = await checkUrl(listing.url);

    if (isValid === false) {
      await db.collection('listings').updateOne(
        { _id: listing._id, url: listing.url, processed_at: listing.processed_at, listing_status: { $ne: 'taken' } },
        { $set: { url_is_valid: false, listing_status: 'taken', taken_at: new Date() } }
      );
    }

    return NextResponse.json({ url_is_valid: isValid });
  } catch (err) {
    console.error('[/api/listings/[id]/check]', err);
    return NextResponse.json({ error: 'Check failed' }, { status: 500 });
  }
}