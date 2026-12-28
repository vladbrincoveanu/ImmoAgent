import type { ListingBase } from './types';

export type PurchasePage = {
  revision?: string;
  listings: ListingBase[]; total: number; inventoryTotal: number | null; nextOffset: number | null;
  locked?: boolean;
};
export type DashboardSnapshot<T = PurchasePage> = { page: T; loadedAt: number };
// Bump when changes to ranking data invalidate prepared rankings and cached pages.
export const BUYER_VERSION = 'buyer-v3';
// Older rankings that may stand in until one exists for BUYER_VERSION, newest first. Reset to [] with every bump.
// List a version only if today's code would show the same homes, linked ads, tenancies, prices and dates from it.
// buyer-v2 stays out. It dates homes too late, and by misreading "Top 3-Zimmer" as a door number it can merge
// two flats or miss the linked ad that discloses a tenancy.
export const READABLE_VERSIONS: string[] = [];
export const DEFAULT_MAP_QUERY = 'sort=score_desc';
export const MAX_PURCHASE_AGE_MS = 5 * 60_000;

// Server invalidation cannot evict prefetched pages from other tabs.
// Share only the invalidation time, with an in-memory fallback for blocked storage.
export const INVALIDATION_HEADER = 'X-Purchase-Invalidated-At';
const key = 'dashboard-invalidated-at';
let invalidatedAt = 0;

function latestInvalidation() {
  try { return Math.max(invalidatedAt, Number(localStorage.getItem(key)) || 0); }
  catch { return invalidatedAt; }
}

export async function observePurchaseInvalidation(response: Response) {
  // Compare server timestamps even when the device clock is off.
  const cutoff = Number(response.headers.get(INVALIDATION_HEADER));
  if (!cutoff) return;
  invalidatedAt = Math.max(invalidatedAt, cutoff);
  // Serialize only writes. A delayed Refresh must not undo a newer withdrawal.
  const save = () => localStorage.setItem(key, String(latestInvalidation()));
  try {
    if (navigator.locks) await navigator.locks.request(key, save);
    else save();
  } catch { /* This tab still has the timestamp. */ }
}

export function initialPurchasePage<T>(snapshot: DashboardSnapshot<T> | null, maxAge = MAX_PURCHASE_AGE_MS) {
  if (!snapshot || Date.now() - snapshot.loadedAt > maxAge) return null;
  return snapshot.loadedAt > latestInvalidation() ? snapshot.page : null;
}
