import { purchaseFacts } from '@/lib/purchase-listing-query';
import { currentListing, walkMinutes } from '@/lib/purchase-quality';
import { listingPhoto } from '@/lib/listing-photo';
import { NextRequest, NextResponse } from 'next/server';
import { privateTransferRent } from '@/lib/coop-query';
import { getDb, ObjectId } from '@/lib/mongodb';
import { validateObjectId } from '@/lib/validators';
import { DEFAULT_PROFILE, isValidProfile } from '@/lib/profile';
import { listingWithArea } from '@/lib/nearby-places';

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
    const listing = await db.collection('listings').findOne({
      _id: new ObjectId(validId), ...currentListing(),
    });

    if (!listing) {
      return NextResponse.json({ error: 'Not found' }, { status: 404 });
    }

    // Per-profile score override (?profile=...)
    const { searchParams } = new URL(req.url);
    const profileParam = searchParams.get('profile');
    const profile = isValidProfile(profileParam) ? (profileParam as string) : DEFAULT_PROFILE;
    const scores = (listing as { scores?: Record<string, number | null> }).scores;
    const profileScore = (scores?.[profile] ?? listing.score ?? null) as number | null;

    // Flatten for response
    const result: Record<string, unknown> = { _id: listing._id.toString() };
    for (const [key, value] of Object.entries(listing)) {
      if (key === '_id' || key === 'entrance_label' || key === 'street_label') continue;
      if (value instanceof ObjectId) {
        result[key] = value.toString();
      } else {
        result[key] = value;
      }
    }
    // Override the score field to reflect the active profile
    result['image_url'] = listingPhoto(listing);
    if (listing.coop_kind === 'private_transfer') result['price_total'] = privateTransferRent(listing);
    result['ubahn_walk_minutes'] = walkMinutes(listing);
    result['score'] = profileScore;
    result['profile'] = profile;
    const pin = listingWithArea(listing);
    // Keep the legacy source estimates for API clients. Never reuse a stale
    // radius after the address is rechecked or present it as measured accuracy.
    const estimate = pin.coordinate_source === 'exact' ? 10 : pin.coordinate_source === 'landmark' ? 200 : null;
    Object.assign(result, pin, purchaseFacts(listing), {
      coordinate_precision_m: estimate,
      coordinate_precision_basis: estimate == null ? null : 'source_estimate',
    });
    if (pin.coordinate_source !== 'landmark') result.landmark_hint = null;

    return NextResponse.json(result);
  } catch (err) {
    console.error('[/api/listings/[id]]', err);
    return NextResponse.json({ error: 'Database error' }, { status: 500 });
  }
}
