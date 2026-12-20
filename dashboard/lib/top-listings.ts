import { rankedPurchases } from './ranked-purchases';
import type { RankingPreferences, Ranking } from './purchase-ranking';
import { priceCheck, priceFacets, type PriceContext } from '@/lib/price-check';
import { districtPriceStages, livingAreaStages, purchaseSearchStages, walkMinutes } from '@/lib/purchase-quality';
import { packageStages, purchaseBudget } from '@/lib/purchase-package';
import { loadListingById } from '@/lib/listing-queries';
import { firstPurchasePage, isDefaultPurchasePage } from '@/lib/first-purchase-page';
import { listingPhoto, PHOTO_QUERY } from '@/lib/listing-photo';
import { Db, Document, WithId } from 'mongodb';
import { validateDistrict, validateLimit, validateStatus } from '@/lib/validators';
import { buyerProfile, currentScores, profileScore } from '@/lib/profile';
import { listingLocation } from './listing-location';
import { listingWithArea } from '@/lib/nearby-places';
import { builderOfferStages } from '@/lib/coop-query';
import { listingOrder, purchaseFacts, purchasePreferences, sourceStages } from '@/lib/purchase-listing-query';

type ListingDocument = Document;

export async function topListings(db: Db, searchParams: URLSearchParams, preferences?: RankingPreferences) {
  const genossenschaft = searchParams.get('genossenschaft') === 'true';
  const firstPage = isDefaultPurchasePage(searchParams);
  const financeableOnly = !genossenschaft && searchParams.get('unfinanceable') === 'false';
  const limit = validateLimit(searchParams.get('limit'), firstPage ? 40 : 100);
  const offsetParam = Number(searchParams.get('offset'));
  const offset = Number.isSafeInteger(offsetParam) && offsetParam > 0 ? offsetParam : 0;
  const district = validateDistrict(searchParams.get('district'));
  const profile = buyerProfile(searchParams.get('profile')).key;
  const sortBy = listingOrder(searchParams);
  const ranked = !genossenschaft && profile === 'default' && searchParams.get('ranking') === 'location';
  const filters = new URLSearchParams(searchParams);
  if (ranked) filters.delete('min_score');

  async function loadPage() {
    if (district === null && searchParams.get('district') !== null) {
      console.warn('[/api/listings/top] Invalid district rejected:', searchParams.get('district'));
    }
    const andConditions: Document[] = [
      { title: { $nin: [null, ''] } },
      ...(genossenschaft
        ? [{ price_total: { $gt: 0 } }]
        : [...purchasePreferences(filters), PHOTO_QUERY]),
    ];

    // Apply the dashboard's default down payment rule before counting and paging.
    if (financeableOnly) {
      andConditions.push({ $nor: [{ estimated_down_pct: { $gt: 30 }, bank_score_confidence: { $ne: 'low' } }] });
    }

    const status = validateStatus(searchParams.get('status'));
    if (status !== 'all') {
      if (status === 'active') {
        andConditions.push({ listing_status: { $ne: "taken" } });
      } else if (status === 'taken') {
        andConditions.push({ listing_status: "taken" });
      }
    }

    const belowAvgPct = Math.max(0, Math.min(100, Number(searchParams.get('below_avg_pct') ?? 0)));
    const hasDistrict = { bezirk: { $type: 'string', $ne: '' } };
    if (!ranked && belowAvgPct > 0) andConditions.push(hasDistrict);

    // Apply the budget before limiting results so lower-ranked affordable homes survive.
    const maxPrice = Number(searchParams.get('max_price'));
    if (Number.isFinite(maxPrice) && maxPrice > 0) {
      andConditions.push({ price_total: { $lte: maxPrice } });
    }

    // Co-ops filter once before $facet. Purchases filter rows and count inside
    // $facet so district averages can still include sales without photos.
    const buyerFilter = { $match: { $and: andConditions } };
    const websites = sourceStages(searchParams);
    const inventory = genossenschaft ? [...builderOfferStages(), buyerFilter] : purchaseSearchStages(searchParams);
    const selection = genossenschaft ? [] : [buyerFilter, ...purchaseBudget(searchParams)];
    const signal = AbortSignal.timeout(10_000);
    const page = ranked
      ? await rankedPurchases(db, searchParams, selection, preferences ?? {}, offset, limit, signal)
      : (await db.collection('listings').aggregate<PriceContext & {
      rows: WithId<Document>[]; count: { n: number }[]; revision?: string;
    }>([
      // Narrow both feeds before grouping or applying buyer preferences.
      ...(district ? [{ $match: { bezirk: district } }] : []),
      ...websites,
      ...inventory,
      { $facet: {
        rows: [
          ...selection,
          // A deep page sorts offset + limit rows. Keep only the sort keys and implicit _id.
          { $project: Object.fromEntries(Object.keys(sortBy).map(field => [field, 1])) },
          { $sort: { ...sortBy, _id: 1 } }, { $skip: offset }, { $limit: limit },
          ...loadListingById('_id'),
          ...(genossenschaft ? [] : [...livingAreaStages, ...packageStages()]),
        ],
        count: [...selection, { $count: 'n' }],
        ...(!genossenschaft && !websites.length && priceFacets),
      } },
    ], { signal }).toArray())[0];
    const listings = page?.rows ?? [];
    // The count precedes the final lookup. Subtract only IDs that disappeared
    // from this page, before applying the district-average filter.
    const counted = page?.count[0]?.n ?? 0;
    const expectedRows = Math.max(0, Math.min(limit, counted - offset));
    const missingRows = expectedRows - listings.length;
    const inventoryTotal = counted - missingRows;
    const nextOffset = offset + listings.length < inventoryTotal ? offset + listings.length : null;
    // Co-op rents have no district sales benchmark.
    const districts = [...new Set(listings.map(l => l.bezirk).filter(Boolean))];
    const context = !ranked && websites.length && districts.length
      ? (await db.collection('listings').aggregate<PriceContext>(
          districtPriceStages(districts, true), { signal }).toArray())[0]
      : page;
    const check = priceCheck(context);

    const result = listings.map((l: WithId<ListingDocument>) => {
      const price_total = l.price_total ?? null;
      const ranking: Ranking | undefined = ranked ? l.ranking : undefined;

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
        year_built: l.year_built ?? null,
        score: ranking?.score ?? profileScore(l, profile),
        scores: ranking ? { ...currentScores(l), [profile]: ranking.score } : currentScores(l),
        ...(ranking && { ranking }),
        profile,
        processed_at: l.processed_at,
        first_scraped_at: l.first_scraped_at,
        image_url: listingPhoto(l),
        url_is_valid: l.url_is_valid !== false,
        price_is_estimated: false,
        estimated_down_pct: l.estimated_down_pct ?? undefined,
        estimated_down_pct_kimv: l.estimated_down_pct_kimv ?? undefined,
        estimated_equity_eur: l.estimated_equity_eur ?? undefined,
        bank_score_confidence: l.bank_score_confidence ?? undefined,
        ...(ranking ? listingLocation({ ...l, title: undefined }) : listingWithArea(l)),
        ...check(l),
        ubahn_walk_minutes: walkMinutes(l),
        price_history: (l as { price_history?: import('@/lib/types').PreviousAsk[] }).price_history ?? null,
        address: (l as { address?: string | null }).address ?? null,
        is_genossenschaft: l.is_genossenschaft === true,
      };
    });

    const finalResult = belowAvgPct > 0
      ? result.filter((l) => l.price_vs_avg_pct != null && l.price_vs_avg_pct <= -belowAvgPct)
      : result;
    return { ...(ranked && { revision: page.revision }), listings: finalResult, total: finalResult.length, inventoryTotal, nextOffset };
  }

  if (firstPage && !preferences && !searchParams.has('refresh')) {
    return firstPurchasePage(limit, financeableOnly, loadPage, ranked);
  }

  return { page: await loadPage(), loadedAt: Date.now() };
}
