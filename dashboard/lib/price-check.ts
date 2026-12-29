import type { Document, ObjectId } from 'mongodb';
import type { ListingBase } from './types';

export type PriceContext = {
  zones?: { _id: string; median_m2: number; lower?: number; upper?: number; avg_m2?: number; n: number }[];
  projects?: { ids: ObjectId[] }[];
};

const text = (field: string) => ({ $trim: { input: { $convert: {
  input: field, to: 'string', onNull: '', onError: '',
} } } });

// Without a project ID require a numbered street address. Unrelated ads
// often share a headline such as "PROVISIONSFREI | …" and the same price.
const projectId = { $convert: { input: '$parent_project_id', to: 'long', onNull: 0, onError: 0 } };
export const priceProject = { $switch: {
  branches: [
    { case: { $gt: [projectId, 0] }, then: {
      source: { $ifNull: ['$source_enum', '$source'] }, id: projectId,
    } },
    { case: { $regexMatch: { input: text('$address'), regex: /[a-zäöüß.]\s+\d{1,3}(?![\d.])/i } },
      then: { address: { $toLower: text('$address') } } },
  ],
  default: null,
} };

// Run on the full, deduplicated district inventory before any page, budget,
// photo or buyer filters. Keep only the IDs for repeated project prices.
export const priceFacets = {
  zones: [
    { $match: { bezirk: { $type: 'string', $ne: '' }, price_total: { $gt: 0 } } },
    { $group: {
      _id: '$bezirk', avg_m2: { $avg: { $divide: ['$price_total', '$area_m2'] } }, n: { $sum: 1 },
      median_m2: { $median: { input: { $divide: ['$price_total', '$area_m2'] }, method: 'approximate' } },
    } },
  ],
  projects: [
    { $match: { price_total: { $gt: 0 } } },
    { $project: { bezirk: 1, price_total: 1, area_m2: 1, project: priceProject } },
    { $match: { project: { $nin: [null, ''] } } },
    { $group: {
      _id: { district: '$bezirk', project: '$project', price: '$price_total' },
      smallest: { $min: '$area_m2' }, largest: { $max: '$area_m2' }, ids: { $push: '$_id' },
    } },
    // Ignore floor-area rounding and small differences between similar units.
    { $match: { $expr: { $gte: ['$largest', { $multiply: ['$smallest', 1.05] }] } } },
    { $project: { _id: 0, ids: 1 } },
  ],
};

// A prepared market from an older release has only the median. It is replaced within hours.
export const averageRate = (zone: { avg_m2?: number; median_m2: number }) => zone.avg_m2 ?? zone.median_m2;

export function priceCheck(context?: PriceContext) {
  const districts = new Map(context?.zones?.map(z => [z._id, z]));
  const repeated = new Set(context?.projects?.flatMap(group => group.ids.map(String)));
  return (ad: Document): Pick<ListingBase, 'price_warning' | 'price_vs_avg_pct' | 'price_sample'> => {
    const zone = districts.get(ad.bezirk);
    if (ad.is_genossenschaft || ad.price_total == null) return { price_vs_avg_pct: null };
    // These are reasons to verify the advertised amount, never to change it.
    // Offers decide the price in a sale by offers, so its guide price is no discount.
    const rate = !ad.guide_price && ad.area_m2 > 0 && ad.price_total / ad.area_m2;
    const low = zone && zone.n >= 5 && rate && !ad.needs_work && !ad.not_a_home && rate < zone.median_m2 / 2;
    return {
      price_warning: repeated.has(String(ad._id)) ? 'project' : low ? 'low' : undefined,
      // Per m², because a small home always costs less in total than the average.
      // A let, leasehold or unfinished home is cheaper for a reason, so it is no discount on the median.
      // So is a home that still needs renovation. Its score compares it with others that do.
      price_vs_avg_pct: zone && zone.n >= 10 && rate && !ad.price_excluded && !ad.needs_work ? Math.round((rate / zone.median_m2 - 1) * 100) : null,
      price_sample: zone ? { n: zone.n, median: zone.median_m2, lower: zone.lower, upper: zone.upper } : undefined,
    };
  };
}
