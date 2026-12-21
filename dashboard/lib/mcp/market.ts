import { currentPurchase, marketSaleAd, purchaseStages, sourcedWalk, walkMinutes } from '@/lib/purchase-quality';
import { ObjectId, type Db, type Document } from 'mongodb';
import { z } from 'zod';
import { brand, site } from '@/lib/site';
import { isCommissionFree } from '@/lib/commission-free';
import { tenureExclusions, tenureFacts } from '@/lib/purchase-tenure';
import { packageFacts, packageStages, type Package } from '@/lib/purchase-package';
import { priceTimeline } from '@/lib/property-prices';
import { plausiblePurchaseRate, purchaseDisclosures, purchasePricePerSqmConditions } from '@/lib/purchase-listing-query';
import { energyGrade, ENERGY_GRADES } from '@/lib/energy-grade';
import { PHOTO_QUERY } from '@/lib/listing-photo';
import { distribution, listingHistory, monthOffset, timestamp } from '@/lib/market-history';

export { distribution };
import { estimateRent } from '@/lib/rent-estimate';
import { SOURCE_LABELS } from '@/lib/utils';
import { ACTIVE_LISTING_QUERY, COLLECTIONS } from '@/lib/listing-queries';
import { builderOfferStages, privateTransferStages, privateTransferRent } from '@/lib/coop-query';
import { providerLink } from '@/lib/listing-link';
import { coopSearchFilters, district, filters, pagination, rentFilters } from './search-input';
import { comparableContribution, contributionEstimate, type ComparableContribution, type ContributionEstimate } from '@/lib/contribution';
import { financing, financingQuery, defaultFees, priceForCash } from '@/lib/financing';
import { listingLocation, locationCredit } from '@/lib/listing-location';
import { listingWithTransit, metroDistance } from '@/lib/transit';
import { surroundings } from '@/lib/nearby-places';
import { neighbourhoodFit, limits } from '@/lib/neighbourhood';
import { DISTRICT_CENTROIDS } from '@/lib/district-centroids';
import { deadline } from './access';

export { coopSearchFilters, district, filters, rentFilters } from './search-input';

const percentage = z.number().min(0).max(100).multipleOf(0.01);
const tenure = {
  include_indefinitely_rented: z.boolean().optional().describe('Include disclosed open-ended tenancies. Off by default.'),
  include_leasehold: z.boolean().optional().describe('Include disclosed leased land. Off by default.'),
};
export const saleFilters = z.strictObject({
  ...tenure,
  financing: z.strictObject({
    ltv_pct: percentage.describe('Loan as a percentage of the purchase package. At 100 only fees are paid upfront.'),
    fees_pct: percentage.optional().describe('Upfront charges as a percentage of price, default 11'),
    annual_rate_pct: percentage.optional().describe('Annual interest rate, default 3.8, over 30 years'),
    max_cash_eur: z.number().min(0).max(100_000_000).optional().describe('Down payment plus charges'),
  }).optional(),
  commission_free: z.boolean().optional().describe('Require an explicit commission-free offer for buyers'),
  min_energy_class: z.enum(ENERGY_GRADES).optional().describe('Minimum advertised HWB heating demand grade. B includes B, A, A+ and A++.'),
  min_year_built: z.number().int().min(1).max(9999).optional(),
  ...filters,
  min_price_eur: z.number().min(0).max(100_000_000).optional(),
  max_price_eur: z.number().positive().max(100_000_000).optional()
    .describe('Cap before fees including detected compulsory parking. Unresolved packages are excluded.'),
}).refine(f => f.min_price_eur == null || f.max_price_eur == null || f.min_price_eur <= f.max_price_eur,
  { message: 'min_price_eur must not exceed max_price_eur', path: ['min_price_eur'] });
export const searchFilters = saleFilters.safeExtend({
  verified_only: z.boolean().default(false).describe('Require an advertised house number matched to one city entrance'),
  listing_id: z.string().regex(/^[a-f0-9]{24}$/).optional().describe(`ID from an ${brand} listing link`),
  max_ubahn_distance_m: z.number().int().min(0).max(50000).optional()
    .describe('Straight-line metres to a U-Bahn stop from an entrance, street or publisher pin. Excludes unknown distances.'),
  sort: z.enum(['precision', 'price_asc', 'price_desc', 'area_desc']).default('precision')
    .describe('Precision sorts by location confidence then price. Other orders apply across all location types.'),
  ...pagination,
});
export const comparable = z.strictObject({
  ...tenure,
  district, area_m2: z.number().positive().max(2000),
  asking_price_eur: z.number().positive().max(100_000_000),
});

type Unit = Partial<Package> & {
  address?: string; coordinates?: unknown; coordinate_source?: string;
  _id: ObjectId; bezirk: string; price_total: number; area_m2: number; rooms?: number;
  source_enum?: string; source?: string; score?: number; scores?: { default?: number }; first_scraped_at?: unknown; first_seen_estimated?: boolean;
  monthly_rent_eur?: number | null; builder_url?: string; url?: string;
  contribution_estimate_eur?: ContributionEstimate | null;
  original_contribution_eur?: number | null;
  comparable_contribution?: ComparableContribution | null;
  processed_at?: number | Date; ubahn_walk_source?: string; own_funds?: number; ubahn_walk_minutes?: number; estimated_equity_eur?: number;
  previous_price?: number | null; estimated_rental_yield_pct?: number;
};
type Filter = z.infer<typeof saleFilters> | z.infer<typeof rentFilters>;
const positive = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v > 0;
const present = (v: unknown): v is number => v === 0 || positive(v);
const rate = (u: Unit) => u.price_total / u.area_m2;

export type MarketScope = { db: Db; sourceFilter: Document };

// Older imports can lack either source field. Check the original host too.
// The scope comes from the authenticated key and is never part of a tool schema.
const derStandard = /^\s*der[\s_-]*standard(?:\.at)?\s*$/i;
const restricted = { $nor: [
  { source_enum: derStandard }, { source: derStandard }, { coop_source: derStandard },
  { url: /^\s*(?:https?:\/\/|\/\/)?(?:[\w-]+\.)*derstandard\.at\.?(?=[:/?#]|$)/i },
] };

export function mcpMarket(db: Db, includeDerStandard: boolean): MarketScope {
  return { db, sourceFilter: includeDerStandard ? {} : restricted };
}

type View = {
  photos?: boolean; location?: boolean; listingId?: string;
  sort?: Record<string, 1 | -1>;
};

async function inventoryQuery({ db, sourceFilter }: MarketScope, f: Filter, { photos, location, listingId, sort }: View = {}) {
  const homes = db.collection(COLLECTIONS.LISTINGS);
  let districts = f.districts ?? Object.keys(DISTRICT_CENTROIDS);
  const _id = listingId && new ObjectId(listingId);
  if (_id) {
    // Narrow the initial scan by postcode, then match the ID *after* grouping.
    // Matching only the ID up front could resurrect a superseded repost.
    const target = await homes.findOne({ _id, ...sourceFilter }, { projection: { bezirk: 1 }, ...deadline(4000) });
    if (!target || !districts.includes(target.bezirk)) return null;
    districts = [target.bezirk];
  }
  const rent = 'source' in f;
  const plan = rent ? undefined : f.financing;
  const cap = plan?.max_cash_eur == null ? undefined
    : priceForCash(plan.max_cash_eur, plan.ltv_pct, plan.fees_pct ?? defaultFees);
  const max = rent ? f.max_monthly_rent_eur : Math.min(f.max_price_eur ?? Infinity, cap ?? Infinity);
  // Older private transfers can store a one-time fee in price_total.
  // An unknown monthly rent can qualify only when there is no rent cap.
  const transfer = rent && f.source === 'private_transfer';
  const allowUnknownRent = transfer && max == null;
  const base = rent
    ? {}
    : { ...ACTIVE_LISTING_QUERY, is_genossenschaft: { $ne: true }, coop_kind: { $ne: 'private_transfer' } };
  // Apply any requested commission waiver and energy grade in the Mongo match,
  // before inventory yields even the first candidate for counting or paging.
  const conditions = [
    ...(photos ? [PHOTO_QUERY] : []),
    ...(rent ? [] : [...purchaseDisclosures(f.commission_free, f.min_energy_class), ...tenureExclusions(f)]),
  ];
  const match = {
    ...base,
    ...(conditions.length > 0 && { $and: conditions }),
    // Co-op cards can use an address when the publisher omits the headline.
    ...(photos && !rent && { title: { $nin: [null, ''] } }),
    ...(_id && { _id }),
    bezirk: { $in: districts },
    ...(!allowUnknownRent && {
      [transfer ? 'monthly_rent_eur' : 'price_total']: {
        $gt: 0,
        ...(max != null && Number.isFinite(max) && { $lte: max }),
      },
    }),
    area_m2: { $gte: f.min_area_m2 ?? 1 },
    ...(!rent && f.min_year_built && { year_built: { $gte: f.min_year_built } }),
    ...(f.min_rooms && { rooms: { $gte: f.min_rooms } }),
    ...(f.max_ubahn_walk_minutes !== undefined && { ...sourcedWalk(f.max_ubahn_walk_minutes) }),
  };
  const stages: Document[] = [
    // Exclude ads before grouping so an allowed copy of the same home can win.
    { $match: sourceFilter },
    ...(rent ? (transfer ? privateTransferStages() : builderOfferStages()) : []),
    ...(rent ? [{ $match: match }] : [
      ...purchaseStages(match), ...packageStages(),
      ...(f.min_price_eur != null || plan?.max_cash_eur != null || Number.isFinite(max) ? [{ $match: { package_eur: {
        $gt: 0, ...(f.min_price_eur != null && { $gte: f.min_price_eur }),
        ...(Number.isFinite(max) && { $lte: max }),
      } } }] : []),
    ]),
    { $project: { ...(location && { title: 1, address: 1, coordinates: 1, coordinate_source: 1 }),
      ...(!rent && { package_eur: 1, parking_eur: 1, parking_treatment: 1, stated_package_eur: 1,
        _unpriced: { $eq: ['$package_eur', null] } }),
      ...(location && photos && !rent && {
        source_enum: 1, source: 1, energy_class: 1, hwb_value: 1, hwb_class_verified: 1,
        first_scraped_at: 1, first_seen_estimated: 1, score: 1, 'scores.default': 1,
      }),
      ...(rent && { own_funds: 1, monthly_rent_eur: 1 }),
      ...(rent && location && { comparable_contribution: 1 }),
      ...(transfer && location && { contribution_estimate_eur: 1, original_contribution_eur: 1 }),
      ...(rent && location && !transfer && { builder_url: 1, url: 1 }),
      ...(!location && { processed_at: 1, estimated_equity_eur: 1, estimated_rental_yield_pct: 1 }),
      ...(!rent && !(location && photos) && { previous_price: { $cond: [
        { $isArray: '$price_history' }, { $let: { vars: { last: { $last: '$price_history' } }, in: '$$last.price_total' } }, null,
      ] } }),
      ubahn_walk_source: 1, ubahn_walk_minutes: 1, _id: 1, bezirk: 1, area_m2: 1, price_total: 1, rooms: 1,
    } },
    ...(sort ? [{ $sort: sort }] : []),
  ];
  return { homes, stages, match, rent, transfer, allowUnknownRent };
}

// Stream a narrow projection. A limit before counting or sorting would silently
// change the market being measured and make some results unreachable.
async function* inventory(market: MarketScope, f: Filter, view: View = {}) {
  const query = await inventoryQuery(market, f, view);
  if (!query) return;
  const { homes, stages, rent, transfer, allowUnknownRent } = query;
  for await (const u of homes.aggregate<Unit>(stages, deadline(15000))) {
    if (typeof u.bezirk !== 'string' || !positive(u.area_m2)) continue;
    if (transfer) {
      if (allowUnknownRent || privateTransferRent(u) != null) yield u;
      continue;
    }
    if (!positive(u.price_total) || (!rent && !plausiblePurchaseRate(rate(u)))) continue;
    if (!positive(u.previous_price) || !plausiblePurchaseRate(u.previous_price / u.area_m2)) u.previous_price = undefined;
    yield u;
  }
}

// Atlas limits both transfer speed and in-memory sorts. Read citywide purchases
// as one small result, using the same price check as the stream above.
async function summarize<T extends Document>(market: MarketScope, f: z.infer<typeof saleFilters>, view: View, result: Document) {
  const { homes, stages } = (await inventoryQuery(market, f, view))!;
  return homes.aggregate<T>([...stages, { $match: { $and: purchasePricePerSqmConditions() } }, result], deadline(15000)).toArray();
}

function monthlyRent(row: Unit, source: z.infer<typeof rentFilters>['source']) {
  return source === 'private_transfer' ? privateTransferRent(row) : row.price_total;
}

// Only measure the returned page. Never forward approximate pin coordinates to MCP.
function withArea<T extends { pin: ReturnType<typeof listingLocation> }>({ pin, ...fields }: T) {
  const { transit, places } = surroundings(pin);
  const neighbourhood = transit && places ? {
    places,
    daily_life: neighbourhoodFit(places, transit, 'daily').summary,
    transit: neighbourhoodFit(places, transit, 'transit').summary,
    with_kids: neighbourhoodFit(places, transit, 'kids').summary,
  } : null;
  return { ...fields, transit, neighbourhood };
}

const transitNote = 'Straight-line metres to Wiener Linien stops (CC BY 4.0). Street and publisher origins are approximate.';

const areaNotes = {
  transit_note: transitNote,
  nearby_limits_m: limits,
  neighbourhood_note: 'City place points, straight-line metres from the transit origin. Daily transit needs any one mode. Public primary schools only. Confirm the route and entrance. Datenquelle: Stadt Wien – data.wien.gv.at (CC BY 4.0).',
};

function pageInfo(offset: number, returned: number, matched: number) {
  const next = offset + returned;
  return { matched_listings: matched, offset, next_offset: returned > 0 && next < matched ? next : null };
}

// Only publish known provider sites and public offer identifiers to assistants.
// Other providers remain reachable from the listing page.
const providerHosts = new Set([
  'angebote.sozialbau.at', 'arwag.at', 'bauhilfe.at', 'bwsg.at', 'familienwohnbau.at', 'frieden.at',
  'gesiba.at', 'lebenswert-wohnen.at', 'nhg.at', 'oesw.at', 'oevw.at', 'siedlungsunion.at', 'wohnen.at',
]);

function publicProvider(row: Unit) {
  const link = providerLink(row.builder_url, row.url);
  if (!link) return null;
  const url = new URL(link);
  const host = url.hostname.replace(/^www\./, '');
  if (url.protocol !== 'https:' || url.port || !providerHosts.has(host)) return null;
  for (const [key, value] of url.searchParams) {
    if (host === 'gesiba.at' && key === 'objektnummer' && /^\d{15}$/.test(value)) continue;
    if (host === 'nhg.at' && key === 'id' && /^\d+$/.test(value)) continue;
    if (host === 'oesw.at' && key === 'tx_mhimmo_pi1[erpId]' && z.uuid().safeParse(value).success) continue;
    if (host === 'oesw.at' && key === 'cHash' && /^[a-f0-9]{32}$/i.test(value)) continue;
    return null;
  }
  url.hash = '';
  return url.href;
}

export async function searchCoops(market: MarketScope, f: z.infer<typeof coopSearchFilters>) {
  const hits = [];
  for await (const row of inventory(market, f, { location: true })) {
    const id = String(row._id);
    const contribution = present(row.own_funds) ? row.own_funds : null;
    if (!/^[a-f0-9]{24}$/.test(id) || (f.max_contribution_eur != null &&
      (contribution == null || contribution > f.max_contribution_eur))) continue;
    hits.push({ row, id, rent: monthlyRent(row, f.source), contribution, comparable: comparableContribution(row) });
  }
  hits.sort((a, b) => (a.rent ?? Infinity) - (b.rent ?? Infinity) || b.id.localeCompare(a.id));
  const listings = hits.slice(f.offset, f.offset + f.limit).map(({ row, id, rent, contribution, comparable }) => withArea({
    pin: listingLocation(row),
    listing: site + '/dashboard/listings/' + id, district: row.bezirk,
    ...(f.source === 'builder' && { provider_url: publicProvider(row) }),
    monthly_rent_eur: rent, contribution_eur: contribution,
    ...(comparable && { comparable_contribution: { ...comparable, confidence: 'low' } }),
    ...(f.source === 'private_transfer' && contribution === null &&
      { contribution_estimate_eur: contributionEstimate(row.contribution_estimate_eur),
        ...(positive(row.original_contribution_eur) && { original_contribution_eur: row.original_contribution_eur }) }),
    area_m2: row.area_m2, rooms: positive(row.rooms) ? row.rooms : null,
    ubahn_walk_minutes: walkMinutes(row),
  }));
  return { source: f.source, ...pageInfo(f.offset, listings.length, hits.length), listings,
    ...(listings.some(item => item.transit) && areaNotes),
    note: 'A null rent or contribution means the amount is unknown. ' +
      (listings.some(item => item.comparable_contribution)
        ? 'comparable_contribution is a low-confidence estimate based on similar listings. It is excluded from caps and statistics. ' : '') +
      (f.source === 'private_transfer' ? 'Estimated min and max are equal for a single approximate quote. ' +
        'original_contribution_eur is a past payment. Contribution caps exclude estimates, ranges and past payments. ' : '') +
      'Confirm costs and availability with the provider.' };
}

// shortcut: ranking by location downloads every match, so larger searches are paged by price.
// Raise this once the database can send more than about 1 MB within the tool's deadline.
export const maxRanked = 2000;

// Use the public inventory gates, including photos, and return a strict allowlist.
// Never forward raw listing text, a unit number or a district centre as a home.
export async function searchListings(market: MarketScope, f: z.infer<typeof searchFilters>) {
  const sort: View['sort'] = f.sort === 'area_desc' ? { area_m2: -1, _id: 1 }
    : { _unpriced: 1, package_eur: f.sort === 'price_desc' ? -1 : 1, _id: 1 };
  // The local address index determines precision. Mongo supplies a stable
  // order within each group. Keep at most one page per group at any offset.
  async function scan(skip: number[]) {
    const rows = inventory(market, f, { photos: true, location: true, listingId: f.listing_id, sort });
    const buckets: { row: Unit; pin: ReturnType<typeof listingLocation> }[][] = [[], [], []];
    const counts = [0, 0, 0];
    let candidates = 0, verified = 0, matched = 0;
    for await (const row of rows) {
      if (!/^[a-f0-9]{24}$/.test(String(row._id))) continue;
      const pin = listingLocation(row);
      if (f.max_ubahn_distance_m != null && (metroDistance(pin) ?? Infinity) > f.max_ubahn_distance_m) continue;
      candidates++;
      const exact = pin.coordinate_source === 'exact';
      if (exact) verified++;
      if (f.verified_only && !exact) continue;
      matched++;
      const rank = f.sort !== 'precision' || exact ? 0 : pin.coordinate_source === 'street' ? 1 : 2;
      const index = counts[rank]++;
      if (index >= skip[rank] && buckets[rank].length < f.limit) buckets[rank].push({ row, pin });
    }
    const page = f.offset >= matched ? [] : buckets.flat().slice(0, f.limit);
    return { candidates, verified, matched, counts, page };
  }

  async function manyMatches() {
    if (f.listing_id || f.verified_only || f.max_ubahn_distance_m != null) return false;
    const { homes, match } = (await inventoryQuery(market, f, { photos: true }))!;
    const [count] = await homes.aggregate([{ $match: market.sourceFilter }, { $match: currentPurchase() }, { $match: match },
      { $limit: maxRanked + 1 }, { $count: 'n' }], deadline(5000)).toArray();
    return count?.n > maxRanked;
  }

  async function pageByPrice() {
    const [{ rows, total }] = await summarize<{ rows: Unit[]; total: { n: number }[] }>(market, f, { photos: true, location: true },
      { $facet: { rows: [{ $sort: sort }, { $skip: f.offset }, { $limit: f.limit }], total: [{ $count: 'n' }] } });
    const matched = total[0]?.n ?? 0;
    return { candidates: matched, verified: null, matched, page: rows.map(row => ({ row, pin: listingLocation(row) })) };
  }

  // A single scan suffices for global sorts, the first page and pages starting
  // in the first group. For later groups the first scan tells us how many
  // entrances and streets to subtract from the global offset.
  async function scanPage() {
    const result = await scan([f.offset, 0, 0]);
    const [entrances, streets] = result.counts;
    if (f.offset <= entrances || f.offset >= result.matched) return result;
    const afterEntrances = f.offset - entrances;
    return scan([f.offset, afterEntrances, Math.max(0, afterEntrances - streets)]);
  }
  const many = await manyMatches();
  const { candidates, verified, matched, page } = many ? await pageByPrice() : await scanPage();
  const unranked = many && f.sort === 'precision';

  // Only fetch evidence for this page. The response never includes raw copy or unit numbers.
  const evidence = new Map<string, Document>();
  if (page.length) {
    const ids = page.map(({ row }) => row._id);
    const ads = market.db.collection(COLLECTIONS.LISTINGS).find({ _id: { $in: ids }, ...market.sourceFilter }, {
      ...deadline(4000), projection: {
        title: 1, description: 1, purchase_description: 1, special_features: 1, available_from: 1, availability_status: 1,
        maklerprovision_pct: 1, is_provisionsfrei: 1, processed_at: 1,
        ...(f.listing_id && { price_history: 1, area_m2: 1, price_total: 1, first_scraped_at: 1, price_checked_at: 1,
          price_at_scrape: 1, betriebskosten: 1, betriebskosten_estimated: 1, ruecklage_eur_month: 1, sonderumlage_risk: 1 }),
      },
    });
    for await (const ad of ads) evidence.set(String(ad._id), ad);
  }
  const plan = f.financing;
  const listings = page.map(({ row, pin }) => {
    const id = String(row._id);
    const portal = row.source_enum ?? row.source;
    const first = row.first_seen_estimated ? null : timestamp(row.first_scraped_at, Date.now());
    const rawScore = row.scores?.default ?? row.score;
    const score = present(rawScore) && rawScore <= 100 ? rawScore : null;
    const exact = pin.coordinate_source === 'exact';
    const ad = evidence.get(id) ?? {};
    const observed = timestamp(ad.processed_at, Date.now() + 300000);
    const estimate = plan && row.package_eur ? financing(row.package_eur, plan.ltv_pct, plan.fees_pct, plan.annual_rate_pct) : undefined;
    return withArea({
      listing_id: id, listing: site + '/dashboard/listings/' + id + financingQuery(estimate),
      portal: typeof portal === 'string' && Object.hasOwn(SOURCE_LABELS, portal) ? portal : null,
      first_seen: first ? new Date(first).toISOString() : null,
      score, score_basis: score == null ? null : row.scores?.default != null ? 'default_profile' : 'listing',
      district: row.bezirk, area_m2: row.area_m2, rooms: positive(row.rooms) ? row.rooms : null,
      asking_eur: row.price_total, eur_per_m2: Math.round(rate(row) * 100) / 100,
      ubahn_walk_minutes: walkMinutes(row),
      ...packageFacts(row), ...tenureFacts(ad),
      package_basis: row.package_eur == null ? 'unresolved' : row.stated_package_eur ? 'advertised_total'
        : row.parking_treatment === 'required_extra' ? 'headline_plus_parking' : 'headline',
      observed_at: observed ? new Date(observed).toISOString() : null,
      ...(f.listing_id && {
        asking_history: priceTimeline(ad)?.asks.slice(-20).map(({ at, price }) => ({
          since: at ? new Date(at).toISOString() : null, asking_eur: price,
        })) ?? [],
        operating_costs_monthly_eur: positive(ad.betriebskosten) && ad.betriebskosten_estimated === false ? ad.betriebskosten : null,
        reported_reserve_eur: positive(ad.ruecklage_eur_month) ? ad.ruecklage_eur_month : null,
        special_payment_mentioned: ad.sonderumlage_risk === true ? true : null,
      }),
      commission_free: f.commission_free || isCommissionFree(ad) ? true : null,
      hwb_grade: energyGrade(row), ...(estimate && { financing: estimate }),
      pin, precision: exact ? 'entrance' : pin.coordinate_source, coordinates: exact ? pin.coordinates : null,
    });
  });
  return { candidates, verified_entrances: verified, ...pageInfo(f.offset, listings.length, matched),
    sort: unranked ? 'price_asc' : f.sort, listings, source: locationCredit, ...areaNotes,
    buyer_check: site + '/buyer-check',
    buyer_note: 'Price limits and loans use the package before fees. If no extras are detected, only the headline is known. Null means unresolved. Confirm the full price and vacant handover in writing. Asking history covers this ad only. Missing observations tell us nothing about sales or changes. Monthly components can overlap. Verify reserve scope and any special payments with the manager before adding costs.',
    note: (unranked ? 'Too many matches to order by location, so the lowest price comes first. Choose fewer districts to order by location. ' : '') +
      'Coordinates identify verified entrances. Walking times come only from the ad. Scores vary with portal coverage. A listing score has no confirmed profile. Edited reposts may appear separately.' };
}

function districtSummary(group: Unit[], f: Filter) {
  const postcode = group[0].bezirk;
  const stats = (key: keyof Unit) => distribution(group.map(u => u[key]));
  const shared = { postcode, listings: group.length, area_m2: stats('area_m2'),
    ubahn_walk_minutes: distribution(group.map(walkMinutes)) };
  if ('source' in f) return { ...shared,
    monthly_rent_eur: distribution(group.map(u => monthlyRent(u, f.source))), upfront_funds_eur: stats('own_funds') };

  const plan = f.financing;
  const plans = plan ? group.flatMap(u => u.package_eur
    ? [financing(u.package_eur, plan.ltv_pct, plan.fees_pct, plan.annual_rate_pct)] : []) : [];
  // Don't mix stored estimates and the fixed district model in one distribution.
  const stored = stats('estimated_rental_yield_pct');
  const rents = stored.n ? [] : group.map(u => estimateRent(u.area_m2, u.price_total, postcode));
  return { ...shared, asking_eur: stats('price_total'), package_eur: stats('package_eur'), eur_per_m2: distribution(group.map(rate)),
    ...(plan ? {
      ltv_pct: plan.ltv_pct,
      estimated_equity_eur: distribution(plans.map(p => p.down_payment_eur)),
      cash_needed_eur: distribution(plans.map(p => p.cash_needed_eur)),
      monthly_payment_eur: distribution(plans.map(p => p.monthly_payment_eur)),
    } : { estimated_equity_eur: stats('estimated_equity_eur') }),
    yield_basis: stored.n ? 'stored_estimates' : 'district_rent_model',
    assumed_monthly_rent_eur_per_m2: rents[0]?.rent_per_m2 ?? null,
    estimated_yield_pct: stored.n ? stored : distribution(rents.map(r => r.gross_yield_pct)),
    reduced_since_last_price: group.filter(u => positive(u.previous_price) && u.previous_price > u.price_total).length };
}

export async function floorAreas(market: MarketScope, max_price_eur: number) {
  const rows = await summarize<{ _id: string; areas: number[] }>(market, { max_price_eur }, { photos: true },
    { $group: { _id: '$bezirk', areas: { $push: '$area_m2' } } });
  return rows.map(({ _id, areas }) => ({ postcode: _id, listings: areas.length, median: distribution(areas).median ?? 0 }));
}

export async function compare(market: MarketScope, f: Filter) {
  // Compute exact quartiles a district at a time instead of retaining the entire city.
  const districts = [];
  let group: Unit[] = [];
  let latest = 0, listings = 0;
  const now = Date.now();
  for await (const row of inventory(market, f, { sort: { bezirk: 1 } })) {
    if (group.length && group[0].bezirk !== row.bezirk) {
      districts.push(districtSummary(group, f));
      group = [];
    }
    group.push(row);
    listings++;
    latest = Math.max(latest, timestamp(row.processed_at, now + 300000) ?? 0);
  }
  if (group.length) districts.push(districtSummary(group, f));
  const rent = 'source' in f;
  return { as_of: latest ? new Date(latest).toISOString() : null, market: rent ? f.source : 'purchase',
    listings, districts,
    ...(!rent && { yield_note: 'Where stored estimates are missing for a whole district, gross yield uses the dashboard’s fixed district rent assumption, annualised and divided by asking price. Actual rent and expenses are unknown.' }) };
}

export async function benchmark(market: MarketScope, f: z.infer<typeof comparable>) {
  const rates = [];
  const filter = saleFilters.parse({ districts: [f.district], include_leasehold: f.include_leasehold,
    include_indefinitely_rented: f.include_indefinitely_rented });
  // Decimal areas exactly on either boundary can round outwards on subtraction.
  const tolerance = (.15 + Number.EPSILON) * f.area_m2;
  for await (const row of inventory(market, filter)) {
    if (Math.abs(row.area_m2 - f.area_m2) <= tolerance) rates.push(rate(row));
  }
  const prices = distribution(rates);
  const target = f.asking_price_eur / f.area_m2;
  return { district: f.district, area_tolerance_pct: 15,
    basis: 'Vienna advertised headline prices only. Tenure filters cannot establish vacant possession or land ownership.',
    include_leasehold: !!f.include_leasehold, include_indefinitely_rented: !!f.include_indefinitely_rented, comparable_eur_per_m2: prices,
    target_eur_per_m2: Math.round(target),
    versus_median_pct: prices.median ? Math.round((target / prices.median - 1) * 1000) / 10 : null };
}

export async function reductions(market: MarketScope, f: z.infer<typeof saleFilters>) {
  let compared = 0, reduced = 0;
  const limit = 25;
  const [{ rows, total }] = await summarize<{ rows: Unit[]; total: { n: number }[] }>(market, f, { location: true },
    { $facet: { rows: [{ $match: { previous_price: { $gt: 0 } } }], total: [{ $count: 'n' }] } });
  const cuts: { row: Unit; id: string; previous: number; pct: number }[] = [];
  for (const row of rows) {
    const previous = row.previous_price;
    if (!positive(previous) || !plausiblePurchaseRate(previous / row.area_m2)) continue;
    compared++;
    if (previous <= row.price_total) continue;
    reduced++;

    // Search from the tail so a cut below the current top 25 needs one comparison.
    const id = String(row._id);
    const pct = Math.round(1000 * (1 - row.price_total / previous)) / 10;
    const index = cuts.findLastIndex(cut => cut.pct > pct || (cut.pct === pct && cut.id < id)) + 1;
    if (index >= limit) continue;
    cuts.splice(index, 0, { row, id, previous, pct });
    if (cuts.length > limit) cuts.pop();
  }
  return { matched_listings: total[0]?.n ?? 0, listings_with_previous_price: compared, reduced_listings: reduced, transit_note: transitNote,
    largest_reductions: cuts.map(({ row, id, previous, pct }) => ({
      ...(/^[a-f0-9]{24}$/.test(id) && { listing: site + '/dashboard/listings/' + id }),
      district: row.bezirk, area_m2: row.area_m2, previous_eur: previous, asking_eur: row.price_total, ...packageFacts(row),
      reduction_pct: pct, transit: listingWithTransit(row).transit,
    })) };
}

export const historyFilter = z.strictObject({
  district, months: z.number().int().min(1).max(24).default(12),
});

export async function marketHistory({ db, sourceFilter }: MarketScope, f: z.infer<typeof historyFilter>) {
  const end = new Date();
  const start = new Date(Date.UTC(end.getUTCFullYear(), end.getUTCMonth() - f.months + 1, 1));
  const first = start.toISOString().slice(0, 7);
  const groups = new Map<string, { taken: number; sold: number; days: number[]; rates: number[] }>();
  for (let i = 0; i < f.months; i++) groups.set(monthOffset(first, i), { taken: 0, sold: 0, days: [], rates: [] });
  // One home can have distinct removals on different portals. Do not group its ads here.
  const rows = db.collection(COLLECTIONS.LISTINGS).find({
    ...marketSaleAd, bezirk: f.district, $and: [sourceFilter],
    $or: [{ listing_status: 'taken' }, { 'relist_events.0': { $exists: true } }],
  }, {
    ...deadline(15000),
    projection: {
      _id: 0, listing_status: 1, taken_at: 1, first_scraped_at: 1, first_seen_estimated: 1, offline_reason: 1,
      area_m2: 1, price_total: 1, price_at_removal: 1, 'relist_events.delisted_at': 1,
      'relist_events.republished_at': 1, 'relist_events.reason': 1, 'relist_events.price_at_removal': 1,
    },
  });
  for await (const row of rows) {
    for (const period of listingHistory(row, end.getTime()).periods) {
      if (!period.end || period.end < start.getTime()) continue;
      const group = groups.get(new Date(period.end).toISOString().slice(0, 7))!;
      group.taken++;
      if (period.sold) group.sold++;
      if (period.start) group.days.push((period.end - period.start) / 86400000);
      if (positive(period.last) && positive(row.area_m2)) {
        const sqm = period.last / row.area_m2;
        if (plausiblePurchaseRate(sqm)) group.rates.push(sqm);
      }
    }
  }
  const months = Array.from(groups, ([month, { taken, sold, days, rates }], index) => ({
    month, partial: index === groups.size - 1, taken, reported_sold: sold,
    days_listed: distribution(days), final_asking_eur_per_m2: distribution(rates),
  }));
  return { district: f.district, since: start.toISOString(), months,
    note: 'UTC months of ad removals. Multiple portals can report the same home. Zero can mean missing coverage. Days require a known start and prices require a plausible asking rate. A removal or a publisher sold label does not confirm a completed sale.' };
}
