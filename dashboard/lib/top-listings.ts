import { AsyncResource } from 'node:async_hooks';
import type { Db, Document } from 'mongodb';
import { rankedPurchases } from './ranked-purchases';
import type { RankingPreferences } from './purchase-ranking';
import { firstPurchasePage, isDefaultPurchasePage } from './first-purchase-page';
import { listingPhoto } from './listing-photo';
import { validateLimit } from './validators';
import { listingWithArea } from './nearby-places';
import { mapSearchStages } from './purchase-quality';
import { listingOrder, purchaseFacts } from './purchase-listing-query';
import type { ListingBase, PurchaseFacts } from './types';
import type { PurchasePage } from './dashboard-snapshot';

export function buyerFacts(row: Document): PurchaseFacts {
  const { possession, possession_source, vacancy_disclosed, advertised_lease_end, advertised_handover, leasehold_disclosed,
    leasehold_source, owner_price, investor_only, is_auction, guide_price, not_a_home, restricted_use, needs_work, completion,
    betriebskosten, betriebskosten_estimated, ruecklage_eur_month, monthly_charges_eur, building_loan_eur_month } = row;
  return { ...purchaseFacts(row), possession, possession_source, vacancy_disclosed, advertised_lease_end, advertised_handover,
    leasehold_disclosed, leasehold_source, owner_price, investor_only, is_auction, guide_price, not_a_home, restricted_use, needs_work, completion,
    commission_free: row.commission_free || null, betriebskosten, betriebskosten_estimated, ruecklage_eur_month, monthly_charges_eur, building_loan_eur_month };
}

export function publicListing(row: Document): ListingBase & { is_genossenschaft: boolean } {
  return {
    _id: String(row._id), title: row.title, url: row.url, source_enum: row.source_enum ?? row.source,
    bezirk: row.bezirk, price_total: row.price_total ?? null, ...buyerFacts(row),
    area_m2: row.area_m2, rooms: row.rooms, year_built: row.year_built ?? null,
    score: row.score ?? null, ranking: row.ranking, processed_at: row.processed_at,
    first_scraped_at: row.first_scraped_at, image_url: listingPhoto(row), url_is_valid: row.url_is_valid !== false,
    price_is_estimated: false, estimated_down_pct: row.estimated_down_pct, estimated_down_pct_kimv: row.estimated_down_pct_kimv,
    estimated_equity_eur: row.estimated_equity_eur, bank_score_confidence: row.bank_score_confidence,
    ...listingWithArea(row), price_warning: row.price_warning, price_vs_avg_pct: row.price_vs_avg_pct ?? null, is_genossenschaft: row.is_genossenschaft === true,
    price_sample: row.price_sample, ubahn_walk_minutes: row.ubahn_walk_minutes ?? null,
    price_history: row.owner_price && row.owner_price !== row.headline_price ? null : row.price_history ?? null,
    address: row.address ?? null, unit_count: row.unit_count, lowest_owner_price: row.lowest_owner_price,
  };
}

export async function topListings(db: Db, params: URLSearchParams, preferences?: RankingPreferences, maxLimit = 100) {
  const first = isDefaultPurchasePage(params);
  const limit = validateLimit(params.get('limit'), first ? 40 : maxLimit);
  const offset = Math.max(0, Number.isSafeInteger(Number(params.get('offset'))) ? Number(params.get('offset')) : 0);
  async function loadPage(): Promise<PurchasePage> {
    if (params.get('genossenschaft') === 'true') {
      const [result] = await db.collection('listings').aggregate([...mapSearchStages(params),
        { $facet: { rows: [{ $sort: { ...listingOrder(params), _id: 1 } }, { $skip: offset }, { $limit: limit }],
          count: [{ $count: 'n' }] } }]).toArray();
      const listings = (result?.rows ?? []).map(publicListing);
      const inventoryTotal = result?.count[0]?.n ?? 0;
      return { listings, inventoryTotal, total: listings.length, nextOffset: offset + limit < inventoryTotal ? offset + limit : null };
    }
    const box = params.get('bounds')?.split(',').map(Number);
    const bounds = box?.length === 4 && box.every(Number.isFinite) && box[0] < box[2] && box[1] < box[3] ? box : undefined;
    const result = await rankedPurchases(db, params, preferences,
      { bounds, focus: params.get('focus') ?? '', page: { offset, limit } });
    const { revision, page } = result;
    // Reading rows copies every match in full.
    const rows = page ? [] : result.rows;
    const listings = (page?.rows ?? rows.slice(offset, offset + limit)).map(publicListing);
    return { revision, listings, total: listings.length, inventoryTotal: page?.total ?? rows.length,
      nextOffset: page ? page.next : offset + limit < rows.length ? offset + limit : null };
  }
  if (first && !preferences && !params.has('refresh')) {
    return firstPurchasePage(limit, params.get('unfinanceable') === 'false', AsyncResource.bind(loadPage), true);
  }
  return { page: await loadPage(), loadedAt: Date.now() };
}
