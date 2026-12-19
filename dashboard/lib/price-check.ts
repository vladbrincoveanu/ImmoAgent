import type { Document, ObjectId } from 'mongodb';
import type { ListingBase } from './types';

export type PriceContext = {
  zones?: { _id: string; avg_price: number; median_m2: number; n: number }[];
  projects?: { ids: ObjectId[] }[];
};

const text = (field: string | Document) => ({ $trim: { input: { $convert: {
  input: field, to: 'string', onNull: '', onError: '',
} } } });

// Older ads may lack the publisher's project ID. A numbered street address
// or a shared project heading ("GOLDENER PHÖNIX | …") provides a fallback.
// Never infer a project from a postcode or a shared asking price alone.
const projectId = { $convert: { input: '$parent_project_id', to: 'long', onNull: 0, onError: 0 } };
const project = { $switch: {
  branches: [
    { case: { $gt: [projectId, 0] }, then: {
      source: { $ifNull: ['$source_enum', '$source'] }, id: projectId,
    } },
    { case: { $regexMatch: { input: text('$address'), regex: /[a-zäöüß.]\s+\d{1,3}(?![\d.])/i } },
      then: { address: { $toLower: text('$address') } } },
  ],
  default: { $let: {
    vars: { prefix: { $regexFind: { input: text('$title'), regex: /^([^|]{8,80})\|/ } } },
    in: { $toLower: text({ $first: '$$prefix.captures' }) },
  } },
} };

// Run on the full, deduplicated district inventory before any page, budget,
// photo or buyer filters. Keep only the IDs for repeated project prices.
export const priceFacets = {
  zones: [
    { $match: { bezirk: { $type: 'string', $ne: '' }, price_total: { $gt: 0 } } },
    { $group: {
      _id: '$bezirk', avg_price: { $avg: '$price_total' }, n: { $sum: 1 },
      median_m2: { $median: { input: { $divide: ['$price_total', '$area_m2'] }, method: 'approximate' } },
    } },
  ],
  projects: [
    { $match: { price_total: { $gt: 0 } } },
    { $project: { bezirk: 1, price_total: 1, area_m2: 1, project } },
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

export function priceCheck(context?: PriceContext) {
  const districts = new Map(context?.zones?.map(z => [z._id, z]));
  const repeated = new Set(context?.projects?.flatMap(group => group.ids.map(String)));
  return (ad: Document): Pick<ListingBase, 'price_warning' | 'price_vs_avg_pct'> => {
    const zone = districts.get(ad.bezirk);
    if (ad.is_genossenschaft || ad.price_total == null) return { price_vs_avg_pct: null };
    // These are reasons to verify the advertised amount, never to change it.
    const low = zone && zone.n >= 5 && ad.area_m2 > 0 && ad.price_total / ad.area_m2 < zone.median_m2 / 2;
    return {
      price_warning: repeated.has(String(ad._id)) ? 'project' : low ? 'low' : undefined,
      price_vs_avg_pct: zone && zone.avg_price > 0
        ? Math.round((ad.price_total - zone.avg_price) / zone.avg_price * 100) : null,
    };
  };
}
