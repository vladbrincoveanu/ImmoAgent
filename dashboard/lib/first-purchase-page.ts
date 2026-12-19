import { revalidateTag, unstable_cache } from 'next/cache';
import { INVALIDATION_HEADER, MAX_PURCHASE_AGE_MS, type DashboardSnapshot, type PurchasePage } from './dashboard-snapshot';
import { DEFAULT_PROFILE } from './profile';

const tag = 'first-purchase-page';
const pending = new Map<string, Promise<PurchasePage>>();
let revision = 0;
class PageInvalidated extends Error {}

// Refresh targets the same default page, but the route reads it live before invalidating it.
export function isDefaultPurchasePage(params: URLSearchParams) {
  return [...params].every(([key, value]) =>
    (key === 'sort' && value === 'score_desc') ||
    (key === 'profile' && value === DEFAULT_PROFILE) ||
    (key === 'limit' && (value === '20' || value === '40')) ||
    (key === 'unfinanceable' && value === 'false') ||
    ((key === 'offset' || key === 'min_score') && value === '0') ||
    (key === 'refresh' && value === '1'));
}

export function invalidatePurchasePages() {
  revision++;
  pending.clear();
  revalidateTag(tag);
  return { [INVALIDATION_HEADER]: String(Date.now()) };
}

export async function firstPurchasePage(limit: number, financeableOnly: boolean, load: () => Promise<PurchasePage>) {
  const key = limit + (financeableOnly ? '-financeable' : '-all');

  // Next shares completed results. Also share simultaneous misses on this server.
  function readOnce(): Promise<PurchasePage> {
    const active = pending.get(key);
    if (active) return active;
    const query = load().finally(() => {
      if (pending.get(key) === query) pending.delete(key);
    });
    pending.set(key, query);
    return query;
  }

  async function fill(): Promise<DashboardSnapshot> {
    // Retry once if a withdrawal or Refresh invalidated the in-flight read.
    for (let attempt = 0; attempt < 2; attempt++) {
      const start = revision;
      const page = await readOnce();
      if (start === revision) return { page, loadedAt: Date.now() };
    }
    throw new PageInvalidated('Purchase page invalidated twice during load');
  }

  const cached = unstable_cache(fill, [tag, key], { revalidate: 60, tags: [tag] });
  try {
    const snapshot = await cached();
    // After a quiet period, wait for the background refresh instead of showing old ads.
    return Date.now() - snapshot.loadedAt > MAX_PURCHASE_AGE_MS ? await fill() : snapshot;
  } catch (error) {
    if (!(error instanceof PageInvalidated)) throw error;
    // Keep the live fallback outside unstable_cache so it cannot repopulate a cleared page.
    return { page: await readOnce(), loadedAt: Date.now() };
  }
}
