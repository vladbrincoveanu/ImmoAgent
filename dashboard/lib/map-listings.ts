import { developerOffers } from '@/lib/default-tab-cache';
import { isDefaultPurchasePage } from '@/lib/first-purchase-page';
import { mapSearchStages, walkMinutes } from '@/lib/purchase-quality';
import { listingPhoto } from '@/lib/listing-photo';
import { MapListing } from '@/lib/types';
import { type Db } from 'mongodb';
import { validateLimit, validateObjectId } from '@/lib/validators';
import { buyerProfile, profileScore } from '@/lib/profile';
import { listingWithTransit } from '@/lib/transit';
import { listingOrder, purchaseFacts } from '@/lib/purchase-listing-query';
import type { RankingPreferences } from '@/lib/purchase-ranking';
import { topListings } from '@/lib/top-listings';

/** The map shows the homes of the list, in the same order. Co-ops for rent have their own feed. */
export async function mapListings(db: Db, searchParams: URLSearchParams,
  { preferences, limit }: { preferences?: RankingPreferences; limit?: number } = {}) {
  const focus = validateObjectId(searchParams.get('focus'));
  const params = new URLSearchParams(searchParams);
  params.delete('focus');
  if (limit) params.set('limit', String(limit));
  params.sort();
  // Live updates read the database, except on the shared first page, which every open map would reload.
  const live = params.has('refresh') && !isDefaultPurchasePage(params);
  params.delete('refresh');
  const key = `map ${limit} ${params}`;
  if (params.get('genossenschaft') === 'true') {
    const load = () => pins(db, params, validateLimit(params.get('limit'), 200));
    const { page: rows, loadedAt } = live ? { page: await load(), loadedAt: Date.now() } : await developerOffers.read(key, load);
    return { rows, more: false, loadedAt };
  }
  params.set('ranking', 'location');
  if (focus) params.set('focus', focus);
  const { page, loadedAt } = await topListings(db, params, preferences, limit);
  const rows = page.listings.map((row): MapListing => {
    const pin = { coordinates: row.coordinates ?? null, coordinate_source: row.coordinate_source ?? 'none' };
    return { ...row, ...pin, landmark_hint: null, transit: row.transit ?? null };
  });
  return { rows, more: page.nextOffset !== null, loadedAt };
}

async function pins(db: Db, searchParams: URLSearchParams, limit: number) {
  const profile = buyerProfile(searchParams.get('profile')).key;
  const listings = await db.collection('listings').aggregate([
    ...mapSearchStages(searchParams), { $sort: { ...listingOrder(searchParams), _id: 1 } }, { $limit: limit },
  ], { signal: AbortSignal.timeout(10_000) }).toArray();
  return listings.map((l): MapListing => {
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
      image_url: listingPhoto(l),
      ...listingWithTransit(l),
      landmark_hint: l.landmark_hint || null,
      price_is_estimated: false,
      estimated_down_pct: l.estimated_down_pct ?? undefined,
      estimated_down_pct_kimv: l.estimated_down_pct_kimv ?? undefined,
      estimated_equity_eur: l.estimated_equity_eur ?? undefined,
      bank_score_confidence: l.bank_score_confidence ?? undefined,
      price_vs_avg_pct: null,
      ubahn_walk_minutes: walkMinutes(l),
      is_genossenschaft: l.is_genossenschaft === true,
    };
  });
}
