import { developerOffers, landingPage, landingTag, privateTransfers } from '@/lib/default-tab-cache';
import { revalidateTag } from 'next/cache';
import { NextRequest, NextResponse } from 'next/server';
import { invalidatePurchasePages } from '@/lib/first-purchase-page';
import { currentListing, ordinarySale, sourceAvailable } from '@/lib/purchase-quality';
import { getDb, ObjectId } from '@/lib/mongodb';

function invalidateListing(listing: Record<string, unknown>) {
  revalidateTag(landingTag);
  if (listing.coop_kind === 'private_transfer') privateTransfers.invalidate();
  else if (listing.is_genossenschaft) {
    developerOffers.invalidate();
    landingPage.invalidate();
  }
  else return invalidatePurchasePages();
}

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
    const _id = new ObjectId(id);
    const listing = await db.collection('listings').findOne({ _id, ...currentListing() });

    if (!listing) {
      // The scraper may have withdrawn or reserved this listing since the card was opened.
      // An unknown ID or a rental must not evict the public purchase feed.
      const withdrawn = await db.collection('listings').findOne({
        _id, $and: [
          { $or: [ordinarySale, { is_genossenschaft: true }, { coop_kind: 'private_transfer' }] },
          { $or: [
            { listing_status: 'taken' }, { url_is_valid: false },
            { coop_kind: 'private_transfer', transfer_status: 'reserved' },
          ] },
        ],
      }, { projection: { is_genossenschaft: 1, coop_kind: 1 } });
      const headers = withdrawn ? invalidateListing(withdrawn) : undefined;
      return NextResponse.json({ error: 'Not found' }, { status: 404, headers });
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
    }

    const headers = isValid === false ? invalidateListing(listing) : undefined;
    return NextResponse.json({ url_is_valid: isValid }, { headers });
  } catch (err) {
    console.error('[/api/listings/[id]/check]', err);
    return NextResponse.json({ error: 'Check failed' }, { status: 500 });
  }
}
