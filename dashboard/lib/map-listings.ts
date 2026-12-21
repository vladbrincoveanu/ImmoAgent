import { priceCheck, type PriceContext } from '@/lib/price-check';
import { districtPriceStages, mapSearchStages, type PurchaseWindow, walkMinutes } from '@/lib/purchase-quality';
import { listingPhoto } from '@/lib/listing-photo';
import { MapListing } from '@/lib/types';
import { type Db, Document, ObjectId, WithId } from 'mongodb';
import { validateDistrict, validateLimit, validateObjectId } from '@/lib/validators';
import { buyerProfile, currentScores, profileScore } from '@/lib/profile';
import { listingWithTransit } from '@/lib/transit';
import { listingOrder, purchaseFacts } from '@/lib/purchase-listing-query';
import { listingProjection, missedDeadline } from '@/lib/ranked-purchases';
import { districts as names } from '@/lib/district-names';

export async function mapListings(db: Db, searchParams: URLSearchParams) {
  const focus = validateObjectId(searchParams.get('focus'));
  const limit = validateLimit(searchParams.get('limit'), 200);
  const district = validateDistrict(searchParams.get('district'));
  const profile = buyerProfile(searchParams.get('profile')).key;
  const sortBy = { ...listingOrder(searchParams), _id: 1 };

  if (district === null && searchParams.get('district') !== null) {
    console.warn('[/api/listings/map] Invalid district rejected:', searchParams.get('district'));
  }
  const coop = searchParams.get('genossenschaft') === 'true';
  const collection = db.collection('listings');
  function pins(window?: PurchaseWindow) {
    return collection.aggregate<WithId<Document>>([
      ...mapSearchStages(searchParams, window),
      // A link from a later results page should still open its pin. Keep
      // eligibility, filters and deduplication ahead of the priority sort.
      ...(focus ? [{ $set: { _focused: { $eq: ['$_id', new ObjectId(focus)] } } }] : []),
      { $sort: focus ? { _focused: -1, ...sortBy } : sortBy }, { $limit: limit }, ...(coop ? [] : [listingProjection]),
    ], { signal: AbortSignal.timeout(10_000) }).toArray();
  }
  // The map and list share the same district evidence, independent of filters.
  // Pins are useful without it, so never hold them back for a slow average.
  const prices = coop ? undefined : collection.aggregate<PriceContext>(
    districtPriceStages(district ? [district] : names.map((_, i) => String(1010 + i * 10)), true),
    { signal: AbortSignal.timeout(5_000) }).toArray().then(rows => rows[0]).catch(() => undefined);
  let listings = coop ? [] : await pins({ size: limit + 500, focus });
  // A strict filter may leave too few of the first candidates. Then search the whole inventory.
  if (listings.length < limit) {
    try {
      listings = await pins();
    } catch (error) {
      if (!listings.length || !missedDeadline(error)) throw error;
    }
  }
  const context = await prices;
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
  return result;
}
