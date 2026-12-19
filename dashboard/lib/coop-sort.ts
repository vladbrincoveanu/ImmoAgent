import type { Collection, Document, Sort } from 'mongodb';
import { builderOfferStages, privateTransferStages } from './coop-query';

export type CoopSort = 'newest' | 'rent' | 'capital' | 'size';

export function coopSort(value: unknown, transfers = false): CoopSort {
  if (value === 'rent' || value === 'size' || (value === 'capital' && !transfers)) return value;
  return 'newest';
}

const COOP_LIMIT = 200;

// Rank the entire search before taking the first page. A private transfer's
// price_total may be a one-time fee and must never be treated as rent.
function firstPage(collection: Collection, stages: Document[], sort: CoopSort, transfers: boolean) {
  const recent: Sort = transfers
    ? { first_seen_at: -1, processed_at: -1, _id: -1 }
    : { processed_at: -1, _id: -1 };
  if (sort === 'newest') return collection.aggregate([...stages, { $sort: recent }, { $limit: COOP_LIMIT }]).toArray();

  const rent = transfers ? '$monthly_rent_eur' : '$price_total';
  const field = sort === 'rent' ? rent : sort === 'capital' ? '$own_funds' : '$area_m2';
  // Missing values always follow advertised values. Zero upfront is valid.
  const available = { $and: [
    { $isNumber: field }, { $lte: [field, Number.MAX_VALUE] },
    sort === 'capital' ? { $gte: [field, 0] } : { $gt: [field, 0] },
  ] };
  return collection.aggregate([
    ...stages,
    { $set: { known: available, amount: { $cond: [available, field, null] } } },
    { $sort: { known: -1, amount: sort === 'size' ? -1 : 1, ...recent } },
    { $limit: COOP_LIMIT },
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
