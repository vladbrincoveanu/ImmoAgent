import type { ListingBase } from './types';

export type PurchasePage = {
  revision?: string;
  listings: ListingBase[]; total: number; inventoryTotal: number | null; nextOffset: number | null;
  locked?: boolean;
};
export type DashboardSnapshot<T = PurchasePage> = { page: T; loadedAt: number };
// Bump when changes to ranking data invalidate prepared rankings and cached pages.
export const BUYER_VERSION = 'buyer-v4';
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

// Answers this tab got in the last minute, for going back to a search or between the list and the map.
const KEEP_MS = 60_000;
const answers = new Map<string, { data: unknown; saved: number; served: number }>();

export function rememberAnswer(url: string, data: unknown, response: Response) {
  answers.delete(url);
  // Invalidation times come from the server, so compare them with its clock.
  answers.set(url, { data, saved: performance.now(), served: Date.parse(response.headers.get('Date') ?? '') || 0 });
  if (answers.size > 20) answers.delete(answers.keys().next().value!);
}

export function recallAnswer<T>(url: string): T | undefined {
  const answer = answers.get(url);
  if (answer && performance.now() - answer.saved < KEEP_MS && answer.served > latestInvalidation()) return answer.data as T;
  answers.delete(url);
}

/** Wait for more digits after typing, but not after picking a district or an order. */
export function searchDelay(previous: string | null | undefined, next: string) {
  const typed = (search: string) => {
    const params = new URLSearchParams(search);
    for (const key of ['district', 'sort', 'unfinanceable']) params.delete(key);
    params.sort();
    return params.toString();
  };
  return previous != null && typed(previous) === typed(next) ? 0 : 300;
}
