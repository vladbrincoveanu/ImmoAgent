import { AsyncResource } from 'node:async_hooks';
import { developerOffers, purchaseTabs } from '@/lib/default-tab-cache';
import { isDefaultPurchasePage } from '@/lib/first-purchase-page';
import { priceCheck, type PriceContext } from '@/lib/price-check';
import { districtPriceStages, mapSearchStages, walkMinutes } from '@/lib/purchase-quality';
import { listingPhoto } from '@/lib/listing-photo';
import { MapListing } from '@/lib/types';
import { type Db, Document, ObjectId, WithId } from 'mongodb';
import { validateDistrict, validateLimit, validateMinScore, validateObjectId } from '@/lib/validators';
import { buyerProfile, DEFAULT_PROFILE, profileScore } from '@/lib/profile';
import { listingWithTransit, nearestTransit } from '@/lib/transit';
import { freeListings } from '@/lib/site';
import { listingOrder, purchaseFacts } from '@/lib/purchase-listing-query';
import type { RankingPreferences } from '@/lib/purchase-ranking';
import { listingProjection, listingRanking } from '@/lib/ranked-purchases';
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
  // The walking limit applies after this search, so everyone's destination can share it.
  for (const key of ['dest_lat', 'dest_lon', 'max_commute', 'include_unknown_walk']) params.delete(key);
  // A free search asks for as many homes as Pro does with a walking limit, but may load fewer.
  const key = `map ${limit} ${params}`;
  if (params.get('genossenschaft') === 'true') {
    const load = () => pins(db, params, validateLimit(params.get('limit'), 200));
    const { page: rows, loadedAt } = live ? { page: await load(), loadedAt: Date.now() } : await developerOffers.read(key, load);
    return { rows, more: false, rankingUnavailable: undefined, loadedAt };
  }
  if (buyerProfile(params.get('profile')).key === DEFAULT_PROFILE) params.set('ranking', 'location');
  // The first page has its own shared entry. Next ignores cached values inside another cached call,
  // so load the prepared market outside this one.
  const load = AsyncResource.bind(() => topListings(db, params, preferences, limit));
  const { page, loadedAt } = live || preferences || isDefaultPurchasePage(params) ? await load()
    : (await purchaseTabs.read(key, load)).page;
  const rows = page.listings.map((row): MapListing => {
    const pin = { coordinates: row.coordinates ?? null, coordinate_source: row.coordinate_source ?? 'none' };
    return { ...row, ...pin, landmark_hint: null, transit: nearestTransit(pin) };
  });
  const result = { rows, more: page.nextOffset !== null, rankingUnavailable: page.rankingUnavailable, loadedAt };
  // A free search keeps only the first homes.
  if (!focus || (limit ? rows : rows.slice(0, freeListings)).some(row => row._id === focus)) return result;
  // A link from a later results page should still open its pin, if the home passes the same filters.
  const shown = rows.filter(row => row._id === focus);
  const focused = shown.length ? shown : await pins(db, params, 1, focus, preferences);
  return { ...result, rows: [...focused, ...rows.filter(row => row._id !== focus)] };
}

async function pins(db: Db, searchParams: URLSearchParams, limit: number, focus?: string, preferences?: RankingPreferences) {
  const district = validateDistrict(searchParams.get('district'));
  const profile = buyerProfile(searchParams.get('profile')).key;
  if (district === null && searchParams.get('district') !== null) {
    console.warn('[/api/listings/map] Invalid district rejected:', searchParams.get('district'));
  }
  const ranked = searchParams.has('ranking');
  const search = new URLSearchParams(searchParams);
  // The minimum applies to the ranking, not to the stored score.
  if (ranked) search.delete('min_score');
  const collection = db.collection('listings');
  const listings = await collection.aggregate<WithId<Document>>([
    ...mapSearchStages(search, focus ? { size: 1, focus } : undefined),
    ...(focus ? [{ $match: { _id: new ObjectId(focus) } }] : []),
    { $sort: { ...listingOrder(searchParams), _id: 1 } }, { $limit: limit }, ...(focus ? [listingProjection] : []),
  ], { signal: AbortSignal.timeout(10_000) }).toArray();
  const home = focus ? listings[0] : undefined;
  const [context, ranking] = home ? await Promise.all([
    // The pin is useful without the district average, so never hold it back for a slow one.
    collection.aggregate<PriceContext>(districtPriceStages([home.bezirk], true), { signal: AbortSignal.timeout(5_000) })
      .toArray().then(rows => rows[0]).catch(() => undefined),
    ranked ? listingRanking(db, home, preferences) : undefined,
  ]) : [];
  if (ranking && ranking.score < validateMinScore(searchParams.get('min_score'))) return [];
  const check = priceCheck(context);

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
      score: ranking?.score ?? profileScore(l, profile),
      ...(ranking && { ranking }),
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
}
