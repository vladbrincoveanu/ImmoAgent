import { AsyncResource } from 'node:async_hooks';
import { districtStages, listingProjection, missedDeadline, normalizeDistrict, rankedPurchases, ranksLive, recentlySlow, rememberSlow,
  standardScoreStages, withRankingDeadline } from './ranked-purchases';
import type { RankingPreferences, Ranking } from './purchase-ranking';
import { priceCheck, priceFacets, type PriceContext } from '@/lib/price-check';
import { districtPriceStages, livingAreaStages, purchaseInventoryStages, purchaseSearchStages, walkMinutes } from '@/lib/purchase-quality';
import { packageStages, purchaseBudget } from '@/lib/purchase-package';
import { loadListingById } from '@/lib/listing-queries';
import { firstPurchasePage, isDefaultPurchasePage } from '@/lib/first-purchase-page';
import { listingPhoto, PHOTO_QUERY } from '@/lib/listing-photo';
import { Db, Document, WithId } from 'mongodb';
import { validateDistrict, validateLimit, validateMinScore, validateStatus } from '@/lib/validators';
import { buyerProfile, currentScores, profileScore } from '@/lib/profile';
import { listingLocation } from './listing-location';
import { listingWithArea } from '@/lib/nearby-places';
import { builderOfferStages } from '@/lib/coop-query';
import { listingOrder, profileScoreExpression, purchaseFacts, purchasePreferences, sourceStages } from '@/lib/purchase-listing-query';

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

    // Apply the budget before limiting results so lower-ranked affordable homes survive.
    const maxPrice = Number(searchParams.get('max_price'));
    if (Number.isFinite(maxPrice) && maxPrice > 0) {
      andConditions.push({ price_total: { $lte: maxPrice } });
    }

    // Co-ops filter once before $facet. Purchases filter rows and count inside
    // $facet so district averages can still include sales without photos.
    const websites = sourceStages(searchParams);
    const budget = purchaseBudget(searchParams);
    const continueStandard = offset > 0 && searchParams.get('standard_scores') === '1';
    const refresh = searchParams.has('refresh');
    // Downloading the market is equally slow for every district. Other searches use the shared
    // snapshot, so a slow one says nothing about the next.
    const rankingKey = 'ranking';
    const live = ranksLive(searchParams);
    const rank = ranked && !continueStandard && (refresh || !live || !recentlySlow(rankingKey));
    const rankedPage = rank ? await withRankingDeadline(signal =>
      rankedPurchases(db, searchParams, [{ $match: { $and: andConditions } }, ...budget],
        preferences ?? {}, offset, limit, signal)) : undefined;
    if (rank && live && !rankedPage) rememberSlow(rankingKey);
    // On a slow market read, let MongoDB sort and page the eligible homes.
    // The location scorer normally handles the minimum itself.
    const rankingUnavailable = ranked && !rankedPage;
    // A website filter must not narrow the market. Get the same benchmark
    // before paging when a discount determines which homes even qualify.
    const benchmark = rankingUnavailable && (websites.length || belowAvgPct > 0)
      ? (await db.collection('listings').aggregate<PriceContext>([
          ...districtStages(district), ...purchaseInventoryStages(new URLSearchParams()),
          ...standardScoreStages, { $facet: priceFacets },
        ], { signal: AbortSignal.timeout(10_000) }).toArray().catch(error => {
          // Only a discount search needs the averages to decide which homes qualify.
          if (belowAvgPct > 0 || !missedDeadline(error)) throw error;
          return [];
        }))[0] : undefined;
    let discounted: Document[] = [];
    if (benchmark && belowAvgPct > 0) {
      // Keep priceCheck's order of operations. Math.round ties go toward +infinity.
      const discounts = benchmark.zones?.map(({ _id, avg_price }) => ({
        bezirk: _id, price_total: { $gt: 0 }, $expr: { $lt: [
          { $multiply: [{ $divide: [{ $subtract: ['$price_total', avg_price] }, avg_price] }, 100] },
          0.5 - Math.ceil(belowAvgPct),
        ] },
      }));
      discounted = [discounts?.length ? { $or: discounts } : { _id: { $in: [] } }];
      andConditions.push(...discounted);
    }
    const signal = AbortSignal.timeout(10_000);
    const minimum = rankingUnavailable ? validateMinScore(searchParams.get('min_score')) : 0;
    const buyerFilter = { $match: { $and: [
      ...andConditions,
      ...(minimum ? [{ $expr: { $gte: [profileScoreExpression(profile), minimum] } }] : []),
      ...(belowAvgPct > 0 ? [{ bezirk: { $type: 'string', $ne: '' } }] : []),
    ] } };
    const selection = genossenschaft ? [] : [buyerFilter, ...budget];
    // Without a price sort or budget, only the returned homes need parking costs.
    const deferPackage = !sortBy.package_eur && !budget.length;
    const inventory = genossenschaft ? [...builderOfferStages(), buyerFilter] : purchaseSearchStages(searchParams, {}, deferPackage);
    if (rankingUnavailable) inventory.push(...standardScoreStages);
    const exactPage = async () => (await db.collection('listings').aggregate<PriceContext & {
      rows: WithId<Document>[]; count: { n: number }[];
    }>([
      // Narrow both feeds before grouping or applying buyer preferences.
      ...(rankingUnavailable ? districtStages(district) : district ? [{ $match: { bezirk: district } }] : []),
      ...websites,
      ...inventory,
      { $facet: {
        rows: [
          ...selection,
          // A deep page sorts offset + limit rows. Keep only the sort keys and implicit _id.
          { $project: Object.fromEntries(Object.keys(sortBy).map(field => [field, 1])) },
          { $sort: { ...sortBy, _id: 1 } }, { $skip: offset }, { $limit: limit },
          ...loadListingById('_id'),
          ...(rankingUnavailable ? [normalizeDistrict] : []),
          ...(genossenschaft ? [] : [...livingAreaStages, ...packageStages(), listingProjection]),
        ],
        count: [...selection, { $count: 'n' }],
        ...(!genossenschaft && !websites.length && !benchmark && priceFacets),
      } },
    ], { signal }).toArray())[0];

    // Show the best homes without a total or district averages rather than an error.
    async function quickPage() {
      const size = offset + limit + 500;
      const [quick] = await db.collection('listings').aggregate<{ rows: WithId<Document>[]; loaded: { n: number }[] }>([
        ...districtStages(district), ...websites, ...purchaseSearchStages(searchParams, {}, false, { size, match: discounted }),
        ...standardScoreStages,
        { $facet: {
          rows: [buyerFilter, ...budget, { $sort: { ...sortBy, _id: 1 } }, { $skip: offset }, { $limit: limit + 1 }, listingProjection],
          loaded: [{ $count: 'n' }],
        } },
      ], { signal: AbortSignal.timeout(7_000) }).toArray();
      const rows = quick.rows.slice(0, limit);
      // Implausible prices leave a full set of candidates slightly short of its size.
      const partial = (quick.loaded[0]?.n ?? 0) > size / 2;
      const more = quick.rows.length > limit || (partial && rows.length > 0);
      return { rows, partial, nextOffset: more ? offset + rows.length : null };
    }

    // Without the averages, a discount search cannot tell which homes qualify.
    const canBeQuick = !genossenschaft && (!(belowAvgPct > 0) || !!benchmark);
    const exactKey = `exact ${district} ${budget.length > 0}`;
    type Quick = Awaited<ReturnType<typeof quickPage>>;
    const fillsPage = (found: Quick) => !found.partial || found.rows.length === limit;
    let quick: Quick | undefined;
    let spare: Quick | undefined;
    let page: Partial<Awaited<ReturnType<typeof exactPage>>> | undefined = rankedPage;
    if (!page && canBeQuick && !refresh && recentlySlow(exactKey)) {
      spare = await quickPage().catch(() => undefined);
      if (spare && fillsPage(spare)) quick = spare;
    }
    if (!page && !quick) {
      let timer: ReturnType<typeof setTimeout> | undefined;
      // Give the exact search a head start, then use whichever fills the page first.
      const backup = new Promise<void>(resolve => {
        if (canBeQuick && !spare) timer = setTimeout(() => quickPage().then(found => {
          spare = found;
          if (fillsPage(found)) resolve();
        }).catch(() => { /* The exact search is still running. */ }), 2_500);
      });
      try {
        await Promise.race([exactPage().then(found => { if (!quick) page = found; }), backup]);
      } catch (error) {
        // A strict search may have a few matches among the candidates. They beat an error.
        if (!missedDeadline(error) || !spare?.rows.length) throw error;
      } finally {
        clearTimeout(timer);
      }
      if (!page && spare) {
        quick = spare;
        rememberSlow(exactKey);
      }
    }
    const listings = quick?.rows ?? page?.rows ?? [];
    // The count precedes the final lookup. Subtract only IDs that disappeared
    // from this page, before applying the district-average filter.
    const counted = page?.count?.[0]?.n ?? 0;
    const expectedRows = Math.max(0, Math.min(limit, counted - offset));
    const missingRows = expectedRows - listings.length;
    const inventoryTotal = quick ? null : counted - missingRows;
    const nextOffset = quick ? quick.nextOffset
      : offset + listings.length < counted - missingRows ? offset + listings.length : null;
    // Co-op rents have no district sales benchmark.
    const districts = [...new Set(listings.map(l => l.bezirk).filter(Boolean))];
    const context = benchmark ?? (!rankedPage && !quick && websites.length && districts.length
      ? (await db.collection('listings').aggregate<PriceContext>(
          districtPriceStages(districts, true), { signal }).toArray())[0]
      : page);
    const check = priceCheck(context);

    const result = listings.map((l: WithId<ListingDocument>) => {
      const price_total = l.price_total ?? null;
      const ranking: Ranking | undefined = rankedPage ? l.ranking : undefined;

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
    return { ...(rankedPage && { revision: rankedPage.revision }), ...(rankingUnavailable && { rankingUnavailable }),
      listings: finalResult, total: finalResult.length, inventoryTotal, nextOffset };
  }

  if (firstPage && !preferences && !searchParams.has('refresh')) {
    // Next ignores cached values inside another cached call. Load the prepared market outside this one.
    return firstPurchasePage(limit, financeableOnly, AsyncResource.bind(loadPage), ranked);
  }

  return { page: await loadPage(), loadedAt: Date.now() };
}
