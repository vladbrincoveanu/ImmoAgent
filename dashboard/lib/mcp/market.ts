import { purchaseStages, sourcedWalk, walkMinutes } from '@/lib/purchase-quality';
import type { Db, ObjectId } from 'mongodb';
import { z } from 'zod';
import { site } from '@/lib/site';
import { commissionFreeExpression } from '@/lib/commission-free';
import { purchaseDisclosures } from '@/lib/purchase-listing-query';
import { energyGrade, ENERGY_GRADES } from '@/lib/energy-grade';
import { PHOTO_QUERY } from '@/lib/listing-photo';
import { coerceDateExpr } from '@/lib/mongo-date';
import { ACTIVE_LISTING_QUERY, COLLECTIONS } from '@/lib/listing-queries';
import { coopBaseQuery, privateCoopQuery, privateTransferRent } from '@/lib/coop-query';
import { MAX_CONTRIBUTION_EUR } from '@/lib/coop-limits';
import { financing, financingQuery, defaultFees, priceForCash } from '@/lib/financing';
import { listingLocation, locationCredit } from '@/lib/listing-location';
import { listingWithTransit } from '@/lib/transit';
import { surroundings } from '@/lib/nearby-places';
import { neighbourhoodFit, limits } from '@/lib/neighbourhood';
import { DISTRICT_CENTROIDS } from '@/lib/district-centroids';

export const district = z.enum(Object.keys(DISTRICT_CENTROIDS) as [string, ...string[]]);
export const filters = {
  districts: z.array(district).min(1).max(23).optional().describe('Vienna postcodes, e.g. 1020 and 1030'),
  min_area_m2: z.number().positive().max(2000).optional(),
  min_rooms: z.number().positive().max(30).optional(),
  max_ubahn_walk_minutes: z.number().min(0).max(120).optional(),
};
const percentage = z.number().min(0).max(100).multipleOf(0.01);
export const saleFilters = z.strictObject({
  financing: z.strictObject({
    ltv_pct: percentage.describe('Loan as a percentage of asking price. At 100 only fees are paid upfront.'),
    fees_pct: percentage.optional().describe('Upfront charges as a percentage of price, default 11'),
    annual_rate_pct: percentage.optional().describe('Annual interest rate, default 3.8, over 30 years'),
    max_cash_eur: z.number().min(0).max(100_000_000).optional().describe('Down payment plus charges'),
  }).optional(),
  commission_free: z.boolean().optional().describe('Require an explicit commission-free offer for buyers'),
  min_energy_class: z.enum(ENERGY_GRADES).optional().describe('Minimum advertised HWB heating demand grade. B includes B, A, A+ and A++.'),
  min_year_built: z.number().int().min(1).max(9999).optional(),
  ...filters, max_price_eur: z.number().positive().max(100_000_000).optional(),
});
export const searchFilters = saleFilters.extend({
  verified_only: z.boolean().default(false).describe('Require an advertised house number matched to one city entrance'),
  listing_id: z.string().regex(/^[a-f0-9]{24}$/).optional().describe('ID from an ImmoScouter listing link'),
  limit: z.number().int().min(1).max(25).default(10),
});
export const rentFilters = z.strictObject({
  ...filters, max_monthly_rent_eur: z.number().positive().max(50_000).optional(),
  source: z.enum(['builder', 'private_transfer']).default('builder'),
});
export const coopSearchFilters = rentFilters.extend({
  max_contribution_eur: z.number().min(0).max(MAX_CONTRIBUTION_EUR).optional()
    .describe('Require a disclosed upfront contribution at or below this amount.'),
  limit: z.number().int().min(1).max(25).default(10),
});
export const comparable = z.strictObject({
  district, area_m2: z.number().positive().max(2000),
  asking_price_eur: z.number().positive().max(100_000_000),
});

type Unit = {
  address?: string; coordinates?: unknown; coordinate_source?: string;
  _id: ObjectId; bezirk: string; price_total: number; area_m2: number; rooms?: number;
  monthly_rent_eur?: number | null; commission_free?: boolean;
  processed_at?: number | Date; ubahn_walk_source?: string; own_funds?: number; ubahn_walk_minutes?: number; estimated_equity_eur?: number;
  estimated_rental_yield_pct?: number; price_history?: Array<{ price_total: number }>;
};
type Filter = z.infer<typeof saleFilters> | z.infer<typeof rentFilters>;
const positive = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v > 0;
const present = (v: unknown): v is number => v === 0 || positive(v);
const rate = (u: Unit) => u.price_total / u.area_m2;

// Exact, linearly interpolated quartiles. Missing estimates never become zeros.
export function distribution(values: unknown[]) {
  const sorted = values.filter(present).sort((a,b) => a - b);
  function percentile(p: number) {
    if (!sorted.length) return null;
    const i = (sorted.length - 1) * p;
    const low = sorted[Math.floor(i)];
    return Math.round(100 * (low + (i % 1) * (sorted[Math.ceil(i)] - low))) / 100;
  }
  return { n: sorted.length, p25: percentile(.25), median: percentile(.5), p75: percentile(.75) };
}

async function inventory(db: Db, f: Filter, publicPreview = false, includeLocation = false) {
  const rent = 'source' in f;
  const plan = rent ? undefined : f.financing;
  const cap = plan?.max_cash_eur == null ? undefined
    : priceForCash(plan.max_cash_eur, plan.ltv_pct, plan.fees_pct ?? defaultFees);
  const max = rent ? f.max_monthly_rent_eur : Math.min(f.max_price_eur ?? Infinity, cap ?? Infinity);
  const transfer = rent && f.source === 'private_transfer';
  const allowUnknownRent = transfer && max == null;
  const base = rent
    ? (f.source === 'builder' ? coopBaseQuery() : privateCoopQuery())
    : { ...ACTIVE_LISTING_QUERY, is_genossenschaft: { $ne: true }, coop_kind: { $ne: 'private_transfer' } };
  const conditions = [
    ...(publicPreview ? [PHOTO_QUERY] : []),
    ...(rent ? [] : purchaseDisclosures(f.commission_free, f.min_energy_class)),
  ];
  const match = {
    ...base,
    ...(conditions.length > 0 && { $and: conditions }),
    // Co-op cards can use an address when the publisher omits the headline.
    ...(publicPreview && !rent && { title: { $nin: [null, ''] } }),
    bezirk: { $in: f.districts ?? Object.keys(DISTRICT_CENTROIDS) },
    ...(!allowUnknownRent && {
      [transfer ? 'monthly_rent_eur' : 'price_total']: { $gt: 0, ...(max != null && Number.isFinite(max) && { $lte: max }) },
    }),
    area_m2: { $gte: f.min_area_m2 ?? 1 },
    ...(!rent && f.min_year_built && { year_built: { $gte: f.min_year_built } }),
    ...(f.min_rooms && { rooms: { $gte: f.min_rooms } }),
    ...(f.max_ubahn_walk_minutes !== undefined && { ...sourcedWalk(f.max_ubahn_walk_minutes) }),
  };
  const rows = await db.collection(COLLECTIONS.LISTINGS).aggregate<Unit>([
    ...(rent ? [{ $match: match }] : purchaseStages(match)),
    { $project: { ...(includeLocation && { title: 1, address: 1, coordinates: 1, coordinate_source: 1 }),
      ...(includeLocation && publicPreview && !rent && {
        source_enum: 1, source: 1, energy_class: 1, hwb_value: 1, hwb_class_verified: 1,
        commission_free: f.commission_free ? { $literal: true } : commissionFreeExpression(),
      }),
      processed_at: 1, ubahn_walk_source: 1, _id: 1, bezirk: 1, area_m2: 1, price_total: 1, rooms: 1, own_funds: 1,
      monthly_rent_eur: 1, ubahn_walk_minutes: 1, estimated_equity_eur: 1, estimated_rental_yield_pct: 1,
      'price_history.price_total': 1 } },
    { $limit: 10001 },
  ], { timeoutMS: 4000 }).toArray();
  if (rows.length > 10000) throw new RangeError('Narrow the districts or budget.');
  return rows.filter(u => {
    if (typeof u.bezirk !== 'string' || !positive(u.area_m2)) return false;
    if (transfer) return allowUnknownRent || privateTransferRent(u) != null;
    return positive(u.price_total) && (rent || (rate(u) >= 1000 && rate(u) <= 20000));
  });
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

export async function searchCoops(db: Db, f: z.infer<typeof coopSearchFilters>) {
  const rows = await inventory(db, f, true, true);
  const hits = rows.flatMap(row => {
    const id = String(row._id);
    const contribution = present(row.own_funds) ? row.own_funds : null;
    if (!/^[a-f0-9]{24}$/.test(id) || (f.max_contribution_eur != null &&
      (contribution == null || contribution > f.max_contribution_eur))) return [];
    return [{
      pin: listingLocation(row),
      listing: site + '/dashboard/listings/' + id, district: row.bezirk,
      monthly_rent_eur: monthlyRent(row, f.source), contribution_eur: contribution,
      area_m2: row.area_m2, rooms: positive(row.rooms) ? row.rooms : null,
      ubahn_walk_minutes: walkMinutes(row),
    }];
  }).sort((a, b) => (a.monthly_rent_eur ?? Infinity) - (b.monthly_rent_eur ?? Infinity)
    || b.listing.localeCompare(a.listing));
  const listings = hits.slice(0, f.limit).map(withArea);
  return { source: f.source, matched_listings: hits.length, listings,
    ...(listings.some(item => item.transit) && areaNotes),
    note: 'A null rent or contribution means the amount is unknown. Confirm costs and availability with the provider.' };
}

// Use the public inventory gates, including photos, and return a strict allowlist.
// Never forward raw listing text, a unit number or a district centre as a home.
export async function searchListings(db: Db, f: z.infer<typeof searchFilters>) {
  const rows = await inventory(db, f, true, true);
  const plan = f.financing;
  const hits = rows.flatMap(row => {
    const id = String(row._id);
    if (!/^[a-f0-9]{24}$/.test(id) || (f.listing_id && f.listing_id !== id)) return [];
    const location = listingLocation(row);
    const verified = location.coordinate_source === 'exact';
    const estimate = plan && financing(row.price_total, plan.ltv_pct, plan.fees_pct, plan.annual_rate_pct);
    return [{
      listing: site + '/dashboard/listings/' + id + financingQuery(estimate),
      district: row.bezirk, area_m2: row.area_m2, rooms: positive(row.rooms) ? row.rooms : null,
      asking_eur: row.price_total, ubahn_walk_minutes: walkMinutes(row),
      commission_free: row.commission_free || null, hwb_grade: energyGrade(row),
      ...(estimate && { financing: estimate }),
      pin: location,
      precision: verified ? 'entrance' : location.coordinate_source,
      coordinates: verified ? location.coordinates : null,
    }];
  });
  const verified = hits.filter(hit => hit.precision === 'entrance').length;
  const results = f.verified_only ? hits.filter(hit => hit.precision === 'entrance') : hits;
  const rank = (precision: string) => precision === 'entrance' ? 0 : precision === 'street' ? 1 : 2;
  results.sort((a, b) => rank(a.precision) - rank(b.precision) || a.asking_eur - b.asking_eur
    || a.listing.localeCompare(b.listing));
  return { candidates: hits.length, verified_entrances: verified, matched_listings: results.length,
    listings: results.slice(0, f.limit).map(withArea), source: locationCredit, ...areaNotes,
    note: 'Coordinates identify the registered property entrance. Other pins are approximate. Walking times come only from the ad.' };
}

function drop(u: Unit) {
  const history = u.price_history;
  if (!Array.isArray(history)) return null;
  const before = history.at(-1)?.price_total;
  if (!positive(before) || before <= u.price_total) return null;
  const id = String(u._id);
  return { ...(/^[a-f0-9]{24}$/.test(id) && { listing: site + '/dashboard/listings/' + id }),
    district: u.bezirk, area_m2: u.area_m2, previous_eur: before, asking_eur: u.price_total,
    reduction_pct: Math.round(1000 * (1 - u.price_total / before)) / 10 };
}

export async function compare(db: Db, f: Filter, publicPreview = false) {
  const rows = await inventory(db, f, publicPreview);
  const rent = 'source' in f;
  const districts = [...new Set(rows.map(u => u.bezirk))].sort().map(postcode => {
    const group = rows.filter(u => u.bezirk === postcode);
    const stats = (key: keyof Unit) => distribution(group.map(u => u[key]));
    const shared = { postcode, listings: group.length, area_m2: stats('area_m2'),
      ubahn_walk_minutes: distribution(group.map(walkMinutes)) };
    const plan = !rent && f.financing;
    const plans = plan ? group.map(u => financing(u.price_total, plan.ltv_pct, plan.fees_pct, plan.annual_rate_pct)) : [];
    return rent ? { ...shared, monthly_rent_eur: distribution(group.map(u => monthlyRent(u, f.source))), upfront_funds_eur: stats('own_funds') }
      : { ...shared, asking_eur: stats('price_total'), eur_per_m2: distribution(group.map(rate)),
        ...(plan ? {
          ltv_pct: plan.ltv_pct,
          estimated_equity_eur: distribution(plans.map(p => p.down_payment_eur)),
          cash_needed_eur: distribution(plans.map(p => p.cash_needed_eur)),
          monthly_payment_eur: distribution(plans.map(p => p.monthly_payment_eur)),
        } : { estimated_equity_eur: stats('estimated_equity_eur') }),
        estimated_yield_pct: stats('estimated_rental_yield_pct'),
        reduced_since_last_price: group.filter(drop).length };
  });
  const latest = Math.max(0, ...rows.map(({ processed_at: t }) =>
    t instanceof Date ? t.getTime() : typeof t === 'number' ? (t < 1e12 ? t * 1000 : t) : 0));
  return { as_of: latest ? new Date(latest).toISOString() : null, market: rent ? f.source : 'purchase',
    listings: rows.length, districts };
}

export async function benchmark(db: Db, f: z.infer<typeof comparable>) {
  const rows = (await inventory(db, { districts: [f.district] }))
    .filter(u => Math.abs(u.area_m2 - f.area_m2) <= .15 * f.area_m2);
  const prices = distribution(rows.map(rate));
  const target = f.asking_price_eur / f.area_m2;
  return { district: f.district, area_tolerance_pct: 15, comparable_eur_per_m2: prices,
    target_eur_per_m2: Math.round(target),
    versus_median_pct: prices.median ? Math.round((target / prices.median - 1) * 1000) / 10 : null };
}

export async function reductions(db: Db, f: z.infer<typeof saleFilters>) {
  const rows = await inventory(db, f, false, true);
  const cuts = rows.flatMap(row => {
    const change = drop(row);
    return change ? [{ row, change }] : [];
  }).sort((a, b) => b.change.reduction_pct - a.change.reduction_pct);
  return { matched_listings: rows.length, reduced_listings: cuts.length, transit_note: transitNote,
    largest_reductions: cuts.slice(0, 25).map(({ row, change }) => ({
      ...change, transit: listingWithTransit(row).transit,
    })) };
}

export const historyFilter = z.strictObject({
  district, months: z.number().int().min(1).max(24).default(12),
});

export async function marketHistory(db: Db, f: z.infer<typeof historyFilter>) {
  const end = new Date();
  const start = new Date(Date.UTC(end.getUTCFullYear(), end.getUTCMonth() - f.months + 1, 1));
  const rows = await db.collection(COLLECTIONS.LISTINGS).aggregate<{
    month: string; days: number | null; eur_per_m2: number;
  }>([
    ...purchaseStages({ bezirk: f.district, listing_status: 'taken',
      price_total: { $gt: 0 }, area_m2: { $gt: 0 } }, true),
    { $project: {
      _id: 0, end: coerceDateExpr({ $ifNull: ['$taken_at', null] }),
      start: coerceDateExpr({ $ifNull: ['$first_scraped_at', '$processed_at'] }),
      eur_per_m2: { $divide: ['$price_total', '$area_m2'] },
    } },
    { $match: { end: { $gte: start, $lte: end }, eur_per_m2: { $gte: 1000, $lte: 20000 } } },
    { $project: { month: { $dateToString: { date: '$end', format: '%Y-%m' } },
      days: { $divide: [{ $subtract: ['$end', '$start'] }, 86400000] }, eur_per_m2: 1 } },
    { $limit: 10001 },
  ], { timeoutMS: 4000 }).toArray();
  if (rows.length > 10000) throw new RangeError('Shorten the period.');
  const months = [...new Set(rows.map(r => r.month))].sort().map(month => {
    const group = rows.filter(r => r.month === month);
    return { month, taken: group.length, days_listed: distribution(group.map(r => r.days)),
      final_asking_eur_per_m2: distribution(group.map(r => r.eur_per_m2)) };
  });
  return { district: f.district, since: start.toISOString(), months,
    note: 'UTC months with recorded removals only. A removed listing may have been withdrawn or sold.' };
}
