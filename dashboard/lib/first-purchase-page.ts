import { revalidateTag, unstable_cache } from 'next/cache';
import type { Document } from 'mongodb';
import { DEFAULT_PROFILE } from './profile';

const tag = 'first-purchase-page';
type Page = { listings: Document[]; total: number; inventoryTotal: number; nextOffset: number | null };
type Snapshot = { page: Page; loadedAt: number };
const pending = new Map<string, Promise<Snapshot | null>>();

// Only known defaults can share a page. New filters bypass the cache automatically.
export function isCacheablePurchasePage(params: URLSearchParams) {
  return [...params].every(([key, value]) =>
    (key === 'sort' && value === 'score_desc') ||
    (key === 'profile' && value === DEFAULT_PROFILE) ||
    (key === 'limit' && (value === '20' || value === '40')) ||
    (key === 'unfinanceable' && value === 'false') ||
    ((key === 'offset' || key === 'min_score') && value === '0') ||
    (key === 'refresh' && value === '1'));
}

export function invalidatePurchasePages() {
  pending.clear();
  revalidateTag(tag);
}

export async function firstPurchasePage(limit: number, financeableOnly: boolean, load: () => Promise<Page>) {
  const key = limit + (financeableOnly ? '-financeable' : '-all');

  // Next shares completed results. Also share simultaneous misses on this server.
  function readOnce(): Promise<Snapshot | null> {
    const active = pending.get(key);
    if (active) return active;
    const query = load().then(page => {
      if (pending.get(key) !== query) return null;
      return { page, loadedAt: Date.now() };
    }).finally(() => {
      if (pending.get(key) === query) pending.delete(key);
    });
    pending.set(key, query);
    return query;
  }

  async function fill(): Promise<Snapshot> {
    // Retry once if a withdrawal or Refresh invalidated the in-flight read.
    const snapshot = await readOnce() ?? await readOnce();
    if (!snapshot) throw new Error('Purchase page invalidated twice during load');
    return snapshot;
  }

  const cached = unstable_cache(fill, [tag, key], { revalidate: 60, tags: [tag] });
  const snapshot = await cached();
  // After a quiet period, wait for the background refresh instead of showing old ads.
  return Date.now() - snapshot.loadedAt > 300_000 ? (await fill()).page : snapshot.page;
}
