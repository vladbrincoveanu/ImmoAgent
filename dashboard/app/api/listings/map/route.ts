import { districtPriceStages, mapSearchStages, walkMinutes } from '@/lib/purchase-quality';
import { listingPhoto } from '@/lib/listing-photo';
import { NextRequest, NextResponse } from 'next/server';
import { getDb } from '@/lib/mongodb';
import { MapListing } from '@/lib/types';
import { Document, ObjectId, WithId } from 'mongodb';
import { validateDistrict, validateSort, validateMinScore, validateLimit, validateObjectId } from '@/lib/validators';
import { DEFAULT_PROFILE, isValidProfile } from '@/lib/profile';
import { listingWithTransit } from '@/lib/transit';
import { purchaseFacts } from '@/lib/purchase-listing-query';

export async function GET(request: NextRequest) {
  const { searchParams } = new URL(request.url);
  const focus = validateObjectId(searchParams.get('focus'));
  const limit = validateLimit(searchParams.get('limit'), 200);
  const minScore = validateMinScore(searchParams.get('min_score'));
  const district = validateDistrict(searchParams.get('district'));
  const sort = validateSort(searchParams.get('sort'));
  const genossenschaft = searchParams.get('genossenschaft') === 'true';

  const profileParam = searchParams.get('profile');
  const profile = isValidProfile(profileParam) ? (profileParam as string) : DEFAULT_PROFILE;
  if (profileParam && !isValidProfile(profileParam)) {
    console.warn('[/api/listings/map] Invalid profile rejected:', profileParam);
  }

  const sortOptions: Record<string, Record<string, 1 | -1>> = {
    score_desc:
      profile === DEFAULT_PROFILE
        ? { score: -1, processed_at: -1 }
        : { [`scores.${profile}`]: -1, processed_at: -1 },
    price_asc: { _unpriced: 1, price_total: 1 },
    price_desc: { price_total: -1 },
    date_desc: { processed_at: -1 },
    area_desc: { area_m2: -1 },
  };
  // Co-op rentals carry no score, so score_desc — which the map page always
  // sends as its default — would order them arbitrarily. Newest-first instead;
  // any other explicitly chosen sort (price, area, date) still applies.
  const sortBy = genossenschaft && (sortOptions[sort] ?? sortOptions.score_desc) === sortOptions.score_desc
    ? sortOptions.date_desc
    : (sortOptions[sort] ?? sortOptions.score_desc);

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

      const scores = (l as { scores?: Record<string, number | null> }).scores;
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
        score: (scores?.[profile] ?? l.score ?? null) as number | null,
        scores: scores ?? null,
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

    const finalResult = minScore > 0
      ? result.filter((l) => l.score == null || l.score >= minScore)
      : result;

    return NextResponse.json({ listings: finalResult, total: finalResult.length });
  } catch (err) {
    console.error('[/api/listings/map]', err);
    return NextResponse.json({ error: 'Database error' }, { status: 500 });
  }
}
