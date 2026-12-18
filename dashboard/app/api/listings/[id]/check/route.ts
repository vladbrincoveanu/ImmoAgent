import { NextRequest, NextResponse } from 'next/server';
import { invalidatePurchasePages } from '@/lib/first-purchase-page';
import { currentListing, sourceAvailable } from '@/lib/purchase-quality';
import { getDb, ObjectId } from '@/lib/mongodb';

async function checkUrl(url: string): Promise<boolean | null> {
  try {
    const res = await fetch(url, { method: 'HEAD', redirect: 'follow', signal: AbortSignal.timeout(8000) });
    return sourceAvailable(res, url);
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

    if (listing.coop_kind === 'private_transfer') return NextResponse.json({ url_is_valid: null });
    const isValid = await checkUrl(listing.builder_url || listing.url);

    if (isValid === false) {
      const result = await db.collection('listings').updateOne(
        { _id: listing._id, url: listing.url, builder_url: listing.builder_url ?? null,
          processed_at: listing.processed_at, availability_checked_at: listing.availability_checked_at ?? null,
          listing_status: { $ne: 'taken' } },
        { $set: { url_is_valid: false, listing_status: 'taken', taken_at: new Date(), offline_reason: 'removed' } }
      );
      if (!result.modifiedCount) return NextResponse.json({ url_is_valid: null });
      if (!listing.is_genossenschaft) invalidatePurchasePages();
    }

    return NextResponse.json({ url_is_valid: isValid });
  } catch (err) {
    console.error('[/api/listings/[id]/check]', err);
    return NextResponse.json({ error: 'Check failed' }, { status: 500 });
  }
}
