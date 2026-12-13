import { purchaseStages, sourcedWalk, walkMinutes } from '@/lib/purchase-quality';
import type { Db, ObjectId } from 'mongodb';
import { z } from 'zod';
import { site } from '@/lib/site';
import { PHOTO_QUERY } from '@/lib/listing-photo';
import { coerceDateExpr } from '@/lib/mongo-date';
import { ACTIVE_LISTING_QUERY, COLLECTIONS } from '@/lib/listing-queries';
import { coopBaseQuery, privateCoopQuery } from '@/lib/coop-query';
import { DISTRICT_CENTROIDS } from '@/lib/district-centroids';

export const district = z.enum(Object.keys(DISTRICT_CENTROIDS) as [string, ...string[]]);
export const filters = {
  districts: z.array(district).min(1).max(23).optional().describe('Vienna postcodes, e.g. 1020 and 1030'),
  min_area_m2: z.number().positive().max(2000).optional(),
  min_rooms: z.number().positive().max(30).optional(),
  max_ubahn_walk_minutes: z.number().min(0).max(120).optional(),
};
export const saleFilters = z.strictObject({
  min_year_built: z.number().int().min(1).max(9999).optional(),
  ...filters, max_price_eur: z.number().positive().max(100_000_000).optional(),
});
export const rentFilters = z.strictObject({
  ...filters, max_monthly_rent_eur: z.number().positive().max(50_000).optional(),
  source: z.enum(['builder', 'private_transfer']).default('builder'),
});
export const comparable = z.strictObject({
  district, area_m2: z.number().positive().max(2000),
  asking_price_eur: z.number().positive().max(100_000_000),
});

type Unit = {
  _id: ObjectId; bezirk: string; price_total: number; area_m2: number; rooms?: number;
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

async function inventory(db: Db, f: Filter, publicPreview = false) {
  const rent = 'source' in f;
  const max = rent ? f.max_monthly_rent_eur : f.max_price_eur;
  const base = rent
    ? (f.source === 'builder' ? coopBaseQuery() : privateCoopQuery())
    : { ...ACTIVE_LISTING_QUERY, is_genossenschaft: { $ne: true }, coop_kind: { $ne: 'private_transfer' } };
  const match = {
    ...base, ...(publicPreview && { ...PHOTO_QUERY, title: { $nin: [null, ''] } }),
    bezirk: { $in: f.districts ?? Object.keys(DISTRICT_CENTROIDS) },
    price_total: { $gt: 0, ...(max && { $lte: max }) },
    area_m2: { $gte: f.min_area_m2 ?? 1 },
    ...(!rent && f.min_year_built && { year_built: { $gte: f.min_year_built } }),
    ...(f.min_rooms && { rooms: { $gte: f.min_rooms } }),
    ...(f.max_ubahn_walk_minutes !== undefined && { ...sourcedWalk(f.max_ubahn_walk_minutes) }),
  };
  const rows = await db.collection(COLLECTIONS.LISTINGS).aggregate<Unit>([
    ...(rent ? [{ $match: match }] : purchaseStages(match)),
    { $project: { processed_at: 1, ubahn_walk_source: 1, _id: 1, bezirk: 1, area_m2: 1, price_total: 1, rooms: 1, own_funds: 1,
      ubahn_walk_minutes: 1, estimated_equity_eur: 1, estimated_rental_yield_pct: 1,
      'price_history.price_total': 1 } },
    { $limit: 10001 },
  ], { timeoutMS: 4000 }).toArray();
  if (rows.length > 10000) throw new RangeError('Narrow the districts or budget.');
  return rows.filter(u => typeof u.bezirk === 'string' && positive(u.price_total) && positive(u.area_m2)
    && (rent || (rate(u) >= 1000 && rate(u) <= 20000)));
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
    return rent ? { ...shared, monthly_rent_eur: stats('price_total'), upfront_funds_eur: stats('own_funds') }
      : { ...shared, asking_eur: stats('price_total'), eur_per_m2: distribution(group.map(rate)),
        estimated_equity_eur: stats('estimated_equity_eur'), estimated_yield_pct: stats('estimated_rental_yield_pct'),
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
  const rows = await inventory(db, f);
  const cuts = rows.map(drop).filter(c => c !== null).sort((a,b) => b.reduction_pct - a.reduction_pct);
  return { matched_listings: rows.length, reduced_listings: cuts.length, largest_reductions: cuts.slice(0, 25) };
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
