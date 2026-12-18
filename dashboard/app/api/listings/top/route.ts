import { districtPriceStages, purchaseStages, walkMinutes } from '@/lib/purchase-quality';
import { loadListingById } from '@/lib/listing-queries';
import { firstPurchasePage, invalidatePurchasePages, isCacheablePurchasePage } from '@/lib/first-purchase-page';
import { listingPhoto, PHOTO_QUERY } from '@/lib/listing-photo';
import { NextRequest, NextResponse } from 'next/server';
import { getDb } from '@/lib/mongodb';
import { Db, Document, WithId } from 'mongodb';
import { validateDistrict, validateSort, validateMinScore, validateLimit, validateStatus } from '@/lib/validators';
import { DEFAULT_PROFILE, isValidProfile } from '@/lib/profile';
import { listingWithArea } from '@/lib/nearby-places';
import { coopBaseQuery } from '@/lib/coop-query';
import { purchaseFacts, purchasePreferences, purchasePricePerSqmConditions, sourceStages } from '@/lib/purchase-listing-query';
// eslint-disable-next-line @typescript-eslint/no-require-imports
const config = require('../../../../config.json');

type ListingDocument = Document;

export async function GET(request: NextRequest) {
  const { searchParams } = new URL(request.url);
  const genossenschaft = searchParams.get('genossenschaft') === 'true';
  const firstPage = isCacheablePurchasePage(searchParams);
  const financeableOnly = !genossenschaft && searchParams.get('unfinanceable') === 'false';
  const limit = validateLimit(searchParams.get('limit'), firstPage ? 40 : 100);
  const offsetParam = Number(searchParams.get('offset'));
  const offset = Number.isSafeInteger(offsetParam) && offsetParam > 0 ? offsetParam : 0;
  const minScore = validateMinScore(searchParams.get('min_score'));
  const district = validateDistrict(searchParams.get('district'));
  const sort = validateSort(searchParams.get('sort'));

  const profileParam = searchParams.get('profile');
  const profile = isValidProfile(profileParam) ? (profileParam as string) : DEFAULT_PROFILE;
  if (profileParam && !isValidProfile(profileParam)) {
    console.warn('[/api/listings/top] Invalid profile rejected:', profileParam);
  }

  const sortOptions: Record<string, Record<string, 1 | -1>> = {
    score_desc:
      profile === DEFAULT_PROFILE
        ? { score: -1, processed_at: -1 }
        : { [`scores.${profile}`]: -1, processed_at: -1 },
    price_asc: { price_total: 1 },
    price_desc: { price_total: -1 },
    date_desc: { processed_at: -1 },
    area_desc: { area_m2: -1 },
  };
  const sortBy = genossenschaft && (sortOptions[sort] ?? sortOptions.score_desc) === sortOptions.score_desc
    ? sortOptions.date_desc
    : (sortOptions[sort] ?? sortOptions.score_desc);

  async function loadPage(db: Db) {
    if (district === null && searchParams.get('district') !== null) {
      console.warn('[/api/listings/top] Invalid district rejected:', searchParams.get('district'));
    }
    const andConditions: Document[] = [
      { title: { $nin: [null, ''] } },
      ...(genossenschaft
        ? [coopBaseQuery(), { price_total: { $gt: 0 } }]
        : purchasePreferences(searchParams)),
    ];

    // Apply the dashboard's default down payment rule before counting and paging.
    if (financeableOnly) {
      andConditions.push({ $nor: [{ estimated_down_pct: { $gt: 30 }, bank_score_confidence: { $ne: 'low' } }] });
    }

    // min_score is applied AFTER mapping (below), on the profile-resolved
    // score the client actually displays — the raw `score` field can differ
    // from scores.<profile> and filtering on it lets mismatches leak through.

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
    if (belowAvgPct > 0) andConditions.push(hasDistrict);

    // Apply the budget before limiting results so lower-ranked affordable homes survive.
    const maxPrice = Number(searchParams.get('max_price'));
    if (Number.isFinite(maxPrice) && maxPrice > 0) {
      andConditions.push({ price_total: { $lte: maxPrice } });
    }

    // Both feeds require photos before counting and paginating. District
    // averages still use all eligible sales, including those without photos.
    const buyerFilter = { $match: { $and: [...andConditions, PHOTO_QUERY] } };
    const websites = sourceStages(searchParams);
    const inventory = genossenschaft ? [buyerFilter] : purchaseStages({ $and: purchasePricePerSqmConditions() });
    const selection = genossenschaft ? [] : [buyerFilter];
    const signal = AbortSignal.timeout(10_000);
    const [page] = await db.collection('listings').aggregate<{
      rows: WithId<Document>[]; count: { n: number }[]; zones?: { _id: string; avg_price: number }[];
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
        ],
        count: [...selection, { $count: 'n' }],
        ...(!genossenschaft && !websites.length && { zones: [
          { $match: hasDistrict },
          { $group: { _id: '$bezirk', avg_price: { $avg: '$price_total' } } },
        ] }),
      } },
    ], { signal }).toArray();
    const listings = page?.rows ?? [];
    // The count precedes the final lookup. Subtract only IDs that disappeared
    // from this page, before applying the score and district-average filters.
    const counted = page?.count[0]?.n ?? 0;
    const expectedRows = Math.max(0, Math.min(limit, counted - offset));
    const missingRows = expectedRows - listings.length;
    const inventoryTotal = counted - missingRows;
    const nextOffset = offset + listings.length < inventoryTotal ? offset + listings.length : null;
    // Co-op rents have no district sales benchmark.
    const districts = [...new Set(listings.map(l => l.bezirk).filter(Boolean))];
    const zones = websites.length && districts.length
      ? await db.collection('listings').aggregate<{ _id: string; avg_price: number }>(
          districtPriceStages(districts), { signal }).toArray()
      : page?.zones ?? [];
    const zoneAvgMap = new Map(zones.map(z => [z._id, z.avg_price]));

    const PRICE_PER_SQM = (config?.PRICE_PER_SQM as number | undefined) ?? 7000;

    const result = listings.map((l: WithId<ListingDocument>) => {
      const hasPrice = typeof l.price_total === 'number' && l.price_total > 0;
      const price_is_estimated = !hasPrice && typeof l.area_m2 === 'number' && l.area_m2 > 0;
      const price_total = hasPrice
        ? l.price_total
        : price_is_estimated
          ? Math.round(l.area_m2 * PRICE_PER_SQM)
          : null;

      const scores = (l as { scores?: Record<string, number | null> }).scores;
      const bezirkStr = typeof l.bezirk === 'string' ? l.bezirk : null;
      const zoneAvg = bezirkStr ? zoneAvgMap.get(bezirkStr) : undefined;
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
        processed_at: l.processed_at,
        first_scraped_at: l.first_scraped_at,
        image_url: listingPhoto(l),
        url_is_valid: l.url_is_valid !== false,
        price_is_estimated,
        estimated_down_pct: l.estimated_down_pct ?? undefined,
        estimated_down_pct_kimv: l.estimated_down_pct_kimv ?? undefined,
        estimated_equity_eur: l.estimated_equity_eur ?? undefined,
        bank_score_confidence: l.bank_score_confidence ?? undefined,
        ...listingWithArea(l),
        price_vs_avg_pct: priceVsAvgPct,
        ubahn_walk_minutes: walkMinutes(l),
        price_history: (l as { price_history?: Array<{ price_total: number; date: number }> }).price_history ?? null,
        address: (l as { address?: string | null }).address ?? null,
        is_genossenschaft: isCoop,
      };
    });

    let finalResult = belowAvgPct > 0
      ? result.filter((l) => l.price_vs_avg_pct != null && l.price_vs_avg_pct <= -belowAvgPct)
      : result;
    if (minScore > 0) {
      finalResult = finalResult.filter((l) => l.score == null || l.score >= minScore);
    }

    return { listings: finalResult, total: finalResult.length, inventoryTotal, nextOffset };
  }

  try {
    const db = getDb();
    if (!db) {
      return NextResponse.json({ error: 'Database unavailable' }, { status: 503 });
    }
    if (!firstPage) return NextResponse.json(await loadPage(db));

    if (searchParams.has('refresh')) {
      const page = await loadPage(db);
      invalidatePurchasePages();
      return NextResponse.json(page);
    }
    return NextResponse.json(await firstPurchasePage(limit, financeableOnly, () => loadPage(db)));
  } catch (err) {
    console.error('[/api/listings/top]', err);
    return NextResponse.json({ error: 'Database error' }, { status: 500 });
  }
}
