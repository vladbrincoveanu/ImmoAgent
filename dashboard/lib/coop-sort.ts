import type { Collection, Document, ObjectId, Sort } from 'mongodb';
import { builderOfferStages, privateTransferStages } from './coop-query';

export type CoopSort = 'newest' | 'rent' | 'capital' | 'size';

export function coopSort(value: unknown, transfers = false): CoopSort {
  if (value === 'rent' || value === 'size' || (value === 'capital' && !transfers)) return value;
  return 'newest';
}

const COOP_LIMIT = 200;

// Everything /coop and /coop/private read to build a row, helpers included.
// A helper given an unlisted field sees it as missing, so add new ones here.
const OFFER_FIELDS = [
  'url', 'title', 'address', 'bezirk', 'rooms', 'area_m2', 'bautraeger', 'builder_url', 'special_features',
  'image_url', 'minio_image_path', 'coordinates', 'coordinate_source',
  'coop_kind', 'price_total', 'monthly_rent_eur', 'deposit_eur', 'deposit_months', 'abloese_eur',
  'own_funds', 'contribution_estimate_eur', 'original_contribution_eur', 'comparable_contribution',
  'provider_checked_at', 'provider_terms_checked_at', 'transfer_checked_at', 'processed_at',
] as const;
type CoopOffer = { _id: ObjectId } & Partial<Record<typeof OFFER_FIELDS[number], unknown>>;
// Leave the ad text and unused fields in the database.
const PAGE: Document[] = [
  { $limit: COOP_LIMIT },
  { $project: Object.fromEntries(OFFER_FIELDS.map(field => [field, 1])) },
];

// Rank the entire search before taking the first page. A private transfer's
// price_total may be a one-time fee and must never be treated as rent.
function firstPage(collection: Collection, stages: Document[], sort: CoopSort, transfers: boolean) {
  const recent: Sort = transfers
    ? { first_seen_at: -1, processed_at: -1, _id: -1 }
    : { processed_at: -1, _id: -1 };
  if (sort === 'newest') return collection.aggregate<CoopOffer>([...stages, { $sort: recent }, ...PAGE]).toArray();

  const rent = transfers ? '$monthly_rent_eur' : '$price_total';
  const field = sort === 'rent' ? rent : sort === 'capital' ? '$own_funds' : '$area_m2';
  // Missing values always follow advertised values. Zero upfront is valid.
  const available = { $and: [
    { $isNumber: field }, { $lte: [field, Number.MAX_VALUE] },
    sort === 'capital' ? { $gte: [field, 0] } : { $gt: [field, 0] },
  ] };
  return collection.aggregate<CoopOffer>([
    ...stages,
    { $set: { known: available, amount: { $cond: [available, field, null] } } },
    { $sort: { known: -1, amount: sort === 'size' ? -1 : 1, ...recent } },
    ...PAGE,
  ]).toArray();
}

export async function coopOffers(collection: Collection, query: Document, sort: CoopSort, transfers = false) {
  const stages = [...(transfers ? privateTransferStages() : builderOfferStages()), { $match: query }];
  // The map and total describe all matches, independent of the selected order.
  const [docs, districts] = await Promise.all([
    firstPage(collection, stages, sort, transfers),
    collection.aggregate<{ _id: string; count: number }>([
      ...stages, { $group: { _id: '$bezirk', count: { $sum: 1 } } },
    ]).toArray(),
  ]);
  const counts = Object.fromEntries(districts.map(({ _id, count }) => [_id, count]));
  return { docs, counts };
}
