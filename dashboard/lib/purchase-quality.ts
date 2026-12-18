import type { Document, ObjectId } from 'mongodb';
import { coerceDateExpr } from './mongo-date';
import { purchasePricePerSqmConditions } from './purchase-listing-query';
import { ACTIVE_LISTING_QUERY, loadListingById } from './listing-queries';
import { EXCLUDE_RESERVED_TRANSFERS } from './coop-query';

// A live HTTP response alone doesn't confirm that the asking price is current.
// Only a fresh scrape qualifies. Older documents remain available for history.
const week = 7 * 86400;
export function currentPurchase(now = Date.now()) {
  const cutoff = now - week * 1000;
  return {
    ...ACTIVE_LISTING_QUERY,
    ...ordinarySale,
    purchase_reserved: { $ne: true },
    $or: [
      { processed_at: { $gte: cutoff / 1000, $lte: now / 1000 + 300 } },
      { processed_at: { $gte: cutoff, $lte: now + 300000 } },
      { processed_at: { $gte: new Date(cutoff), $lte: new Date(now + 300000) } },
    ],
  };
}

// The two syndicators publish auction estimates even under ordinary sale titles.
export const ordinarySale = {
  is_genossenschaft: { $ne: true }, coop_kind: { $ne: 'private_transfer' },
  $nor: [
    { url: /\/expose\/(123zwangsversteigerung|asyndrom)\//i },
    { title: /\b(?:zwangs)?versteigerung(?:sobjekt)?\b|\bbieterverfahren\b|\bversteigerungstermin\b/i },
  ],
};

// History follows individual sale ads, including withdrawn and relisted ones.
export const marketSaleAd = {
  ...ordinarySale, coop_source: { $ne: 'bautraeger_direct' },
  url: { $not: /\/mietwohnungen\/|\/neubauprojekt\//i },
};

// A transient HEAD failure says nothing about availability. A withdrawn
// Dibeo ad can redirect to a directory with a successful HTTP response.
export function sourceAvailable(response: Pick<Response, 'url' | 'status'>, requested?: string): boolean | null {
  if (response.status === 404 || response.status === 410) return requested && response.url !== requested ? null : false;
  if (response.status !== 200) return null;
  const url = new URL(response.url);
  if (['www.dibeo.at', 'dibeo.at'].includes(url.hostname) && url.searchParams.has('entityRemoved', '1')) return false;
  if (requested && url.href !== requested) {
    const source = new URL(requested);
    const id = source.pathname.match(/-(\d+)\/?$/)?.[1];
    const willhaben = ['www.willhaben.at', 'willhaben.at'];
    if (id && willhaben.includes(source.hostname) && willhaben.includes(url.hostname)
        && url.pathname.startsWith('/iad/') && url.searchParams.getAll('fromExpiredAdId').join() === id) return false;
    if (url.hostname !== source.hostname || url.pathname !== source.pathname) return null;
  }
  return true;
}

// Keep existing co-op detail views available through the shared ID routes.
export function currentListing() {
  return {
    ...EXCLUDE_RESERVED_TRANSFERS,
    $or: [currentPurchase(), { ...ACTIVE_LISTING_QUERY, is_genossenschaft: true },
      { ...ACTIVE_LISTING_QUERY, coop_kind: 'private_transfer' }],
  };
}

export function sourcedWalk(max = 120) {
  return {
    ubahn_walk_source: 'listing',
    ubahn_walk_minutes: { $gt: 0, $lte: max },
  };
}

export function walkMinutes(row: Document): number | null {
  const minutes = row.ubahn_walk_minutes;
  return row.ubahn_walk_source === 'listing' && typeof minutes === 'number'
    && minutes > 0 && minutes <= 120 ? minutes : null;
}

// A numbered unit at a specific address can be repriced. Otherwise require
// matching price as well as title, district, area, rooms, floor and address.
// With incomplete evidence fall back to URL identity. Never delete source rows.
export function purchaseStages(match: Document, historical = false, excludeId?: ObjectId): Document[] {
  const text = (field: string) => ({ $toLower: { $trim: { input: { $convert: {
    input: '$' + field, to: 'string', onNull: '', onError: '',
  } } } } });
  const title = text('title');
  const address = text('address');
  const unit = text('unit_number');
  const identified = { $and: [{ $ne: [unit, ''] }, { $ne: [address, ''] }] };
  const enough = { $and: [{ $ne: [title, ''] }, '$bezirk', '$rooms', '$area_m2'] };
  return [
    { $match: historical ? { $and: [ordinarySale, match] } : {
      ...currentPurchase(), price_total: { $gt: 0 }, area_m2: { $gt: 0 },
      ...(match.bezirk && { bezirk: match.bezirk }),
    } },
    { $set: { _observed: coerceDateExpr({ $ifNull: ['$processed_at', null] }) } },
    { $group: {
      _id: { $cond: [enough, {
        title, address, unit, district: '$bezirk', rooms: '$rooms', floor: { $ifNull: ['$floor', null] },
        area: '$area_m2', price: { $cond: [identified, null, '$price_total'] },
      }, { $ifNull: ['$url', '$_id'] }] },
      // Holding a full listing per home exceeds MongoDB's group memory limit citywide.
      listingId: { $top: { sortBy: { _observed: -1, _id: -1 }, output: '$_id' } },
      ...(excludeId && { containsSubject: { $max: { $eq: ['$_id', excludeId] } } }),
    } },
    ...(excludeId ? [{ $match: { containsSubject: false } }] : []),
    ...loadListingById('listingId'),
    // Apply budget and walk filters to the latest observation only.
    ...(historical ? [] : [{ $match: match }]),
  ];
}

export function districtPriceStages(districts: string[]): Document[] {
  return [
    ...purchaseStages({ bezirk: { $in: districts }, $and: purchasePricePerSqmConditions() }),
    { $group: { _id: '$bezirk', avg_price: { $avg: '$price_total' } } },
  ];
}
