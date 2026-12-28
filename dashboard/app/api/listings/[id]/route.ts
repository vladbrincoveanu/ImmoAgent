import { buyerFacts } from '@/lib/top-listings';
import { assessmentOrAd, publicScore, routedMinutes } from '@/lib/ranked-purchases';
import { purchaseFacts } from '@/lib/purchase-listing-query';
import { propertyPrices } from '@/lib/property-prices';
import { currentListingById, walkMinutes } from '@/lib/purchase-quality';
import { listingPhoto, photoGallery } from '@/lib/listing-photo';
import { NextRequest, NextResponse } from 'next/server';
import { privateTransferRent } from '@/lib/coop-query';
import { getDb, ObjectId } from '@/lib/mongodb';
import { validateObjectId } from '@/lib/validators';
import { buyerProfile, currentScores, profileScore } from '@/lib/profile';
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
    const raw = await currentListingById(db, new ObjectId(validId));

    if (!raw) {
      return NextResponse.json({ error: 'Not found' }, { status: 404 });
    }

    const assessment = raw.is_genossenschaft || raw.coop_kind === 'private_transfer' ? null : await assessmentOrAd(db, raw);
    const listing = assessment?.row ?? raw;
    // Per-profile score override (?profile=...)
    const { searchParams } = new URL(req.url);
    const profile = buyerProfile(searchParams.get('profile')).key;

    // Flatten for response
    const result: Record<string, unknown> = { _id: listing._id.toString() };
    for (const [key, value] of Object.entries(listing)) {
      if (['_id', 'terms_revision', 'linked_terms', 'owner_parking_candidate', 'entrance_label', 'street_label'].includes(key)) continue;
      if (value instanceof ObjectId) {
        result[key] = value.toString();
      } else {
        result[key] = value;
      }
    }
    // Override the score field to reflect the active profile
    result['image_url'] = listingPhoto(listing);
    result['photos'] = assessment ? [] : await photoGallery(db, listing.url);
    result['price_sources'] = await propertyPrices(db, raw);
    if (listing.coop_kind === 'private_transfer') result['price_total'] = privateTransferRent(listing);
    result['ubahn_walk_minutes'] = walkMinutes(listing);
    result['scores'] = currentScores(listing);
    result['score'] = profileScore(listing, profile);
    result['profile'] = profile;
    const pin = listingWithArea(listing, { map: true });
    // Keep the legacy source estimates for API clients. Never reuse a stale
    // radius after the address is rechecked or present it as measured accuracy.
    const estimate = pin.coordinate_source === 'exact' ? 10 : pin.coordinate_source === 'landmark' ? 200 : null;
    Object.assign(result, pin, purchaseFacts(listing), {
      coordinate_precision_m: estimate,
      coordinate_precision_basis: estimate == null ? null : 'source_estimate',
    });
    if (pin.coordinate_source !== 'landmark') result.landmark_hint = null;

    if (assessment) {
      Object.assign(result, buyerFacts(listing), assessment.check, {
        ranking: assessment.ranking, ranking_pending: assessment.pending || undefined,
        score: assessment.ranking ? publicScore(assessment.ranking) : null, scores: null,
        ubahn_walk_minutes: routedMinutes(assessment.ranking), score_breakdown: null,
      });
      for (const key of ['description', 'purchase_description', 'image_urls', 'headline_price', 'home', 'building', 'entrance']) delete result[key];
    }
    return NextResponse.json(result);
  } catch (err) {
    console.error('[/api/listings/[id]]', err);
    return NextResponse.json({ error: 'Database error' }, { status: 500 });
  }
}
