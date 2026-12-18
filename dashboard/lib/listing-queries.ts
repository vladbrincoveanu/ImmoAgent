import { Document } from 'mongodb';

export const COLLECTIONS = {
  LISTINGS: 'listings',
} as const;

// Keep full documents out of memory-bound grouping and sorting stages.
export function loadListingById(localField: string): Document[] {
  return [
    { $lookup: { from: COLLECTIONS.LISTINGS, localField, foreignField: '_id', as: 'listing' } },
    // Drop deleted IDs so $replaceWith always receives an existing listing.
    { $unwind: '$listing' },
    { $replaceWith: '$listing' },
  ];
}

/** "A listing we are still willing to show" — the canonical active predicate
 * used by /coop, the map, the zone-stats and stats/taken routes. Scrapers
 * insert rows WITHOUT `url_is_valid` (invalidation is the only writer of the
 * field, always `False`), so `{ $ne: false }` — not `true` — is the correct
 * liveness gate. `listing_status: 'taken'` is the explicit off-market marker,
 * set by mark_listing_taken / cleanup. */
export const ACTIVE_LISTING_QUERY: Document = {
  url_is_valid: { $ne: false },
  listing_status: { $ne: 'taken' },
};
