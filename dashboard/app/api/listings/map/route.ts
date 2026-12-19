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

    // Compute district avg price for zone-vs-avg calculation (single aggregation)
    const districts = Array.from(new Set(listings.map((l) => l.bezirk).filter((d): d is string => typeof d === 'string' && d.length > 0)));
    const zoneAvgMap: Record<string, number> = {};
    if (districts.length > 0) {
      const zoneStats = await db.collection('listings').aggregate<{ _id: string; avg_price: number }>(
        districtPriceStages(districts)
      ).toArray();
      for (const z of zoneStats) zoneAvgMap[z._id] = z.avg_price;
    }

    const result: MapListing[] = listings.map((l: WithId<Document>) => {
      const price_total = l.price_total ?? null;

      const bezirkStr = typeof l.bezirk === 'string' ? l.bezirk : null;
      const zoneAvg = bezirkStr ? zoneAvgMap[bezirkStr] : undefined;
      // A co-op's price_total is a monthly rent; comparing it to the district's
      // average PURCHASE price would render as "-99% vs Bezirk".
      const isCoop = l.is_genossenschaft === true;
      const priceVsAvgPct = !isCoop && price_total != null && zoneAvg && zoneAvg > 0
        ? Math.round(((price_total - zoneAvg) / zoneAvg) * 100)
        : null;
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
        price_vs_avg_pct: priceVsAvgPct,
        ubahn_walk_minutes: walkMinutes(l),
        is_genossenschaft: isCoop,
      };
    });

    return NextResponse.json({ listings: result, total: result.length });
  } catch (err) {
    console.error('[/api/listings/map]', err);
    return NextResponse.json({ error: 'Database error' }, { status: 500 });
  }
}
