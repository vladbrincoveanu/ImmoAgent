import { priceCheck, type PriceContext } from '@/lib/price-check';
import { districtPriceStages, mapSearchStages, walkMinutes } from '@/lib/purchase-quality';
import { listingPhoto } from '@/lib/listing-photo';
import { NextRequest, NextResponse } from 'next/server';
import { getDb } from '@/lib/mongodb';
import { MapListing } from '@/lib/types';
import { Document, ObjectId, WithId } from 'mongodb';
import { validateDistrict, validateLimit, validateObjectId } from '@/lib/validators';
import { buyerProfile, currentScores, profileScore } from '@/lib/profile';
import { listingWithTransit } from '@/lib/transit';
import { listingOrder, purchaseFacts } from '@/lib/purchase-listing-query';

export async function GET(request: NextRequest) {
  const { searchParams } = new URL(request.url);
  const focus = validateObjectId(searchParams.get('focus'));
  const limit = validateLimit(searchParams.get('limit'), 200);
  const district = validateDistrict(searchParams.get('district'));
  const profile = buyerProfile(searchParams.get('profile')).key;
  const sortBy = { ...listingOrder(searchParams), _id: 1 };

  try {
    const db = getDb();
    if (!db) {
      return NextResponse.json({ error: 'Database unavailable' }, { status: 503 });
    }
    if (district === null && searchParams.get('district') !== null) {
      console.warn('[/api/listings/map] Invalid district rejected:', searchParams.get('district'));
    }
    const listings = await db.collection('listings').aggregate<WithId<Document>>([
      ...mapSearchStages(searchParams),
      // A link from a later results page should still open its pin. Keep
      // eligibility, filters and deduplication ahead of the priority sort.
      ...(focus ? [{ $set: { _focused: { $eq: ['$_id', new ObjectId(focus)] } } }] : []),
      { $sort: focus ? { _focused: -1, ...sortBy } : sortBy }, { $limit: limit },
    ]).toArray();

    // The map and list share the same district evidence, independent of filters.
    const districts = Array.from(new Set(listings.map((l) => l.bezirk).filter((d): d is string => typeof d === 'string' && d.length > 0)));
    const context = districts.length && searchParams.get('genossenschaft') !== 'true'
      ? (await db.collection('listings').aggregate<PriceContext>(districtPriceStages(districts, true)).toArray())[0]
      : undefined;
    const check = priceCheck(context);

    const result: MapListing[] = listings.map((l: WithId<Document>) => {
      const price_total = l.price_total ?? null;

      return {
        _id: l._id.toString(),
        title: l.title,
        url: l.url,
        source_enum: l.source_enum ?? l.source,
        bezirk: l.bezirk,
        price_total,
        ...purchaseFacts(l),
        area_m2: l.area_m2,
        rooms: l.rooms,
        score: profileScore(l, profile),
        scores: currentScores(l),
        profile,
        image_url: listingPhoto(l),
        ...listingWithTransit(l),
        landmark_hint: l.landmark_hint || null,
        price_is_estimated: false,
        estimated_down_pct: l.estimated_down_pct ?? undefined,
        estimated_down_pct_kimv: l.estimated_down_pct_kimv ?? undefined,
        estimated_equity_eur: l.estimated_equity_eur ?? undefined,
        bank_score_confidence: l.bank_score_confidence ?? undefined,
        ...check(l),
        ubahn_walk_minutes: walkMinutes(l),
        is_genossenschaft: l.is_genossenschaft === true,
      };
    });

    return NextResponse.json({ listings: result, total: result.length });
  } catch (err) {
    console.error('[/api/listings/map]', err);
    return NextResponse.json({ error: 'Database error' }, { status: 500 });
  }
}
