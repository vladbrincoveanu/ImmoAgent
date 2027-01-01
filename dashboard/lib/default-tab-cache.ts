import { revalidateTag, unstable_cache } from 'next/cache';
import { MAX_PURCHASE_AGE_MS, type DashboardSnapshot } from './dashboard-snapshot';

class PageInvalidated extends Error {}

// Only share results that do not depend on the visitor, and check access before reading.
// A key must name everything that changes its result.
function tabCache(tag: string, seconds = 60, maxAge = MAX_PURCHASE_AGE_MS) {
  const pending = new Map<string, Promise<unknown>>();
  let revision = 0;

  function invalidate() {
    revision++;
    pending.clear();
    revalidateTag(tag);
  }

  async function read<T>(key: string, load: () => Promise<T>,
    { revalidate = seconds, maxAgeMs = maxAge } = {}): Promise<DashboardSnapshot<T>> {
    // Next shares completed results. Also share simultaneous misses on this server.
    function readOnce(): Promise<T> {
      const active = pending.get(key);
      if (active) return active as Promise<T>;
      const query = load().finally(() => {
        if (pending.get(key) === query) pending.delete(key);
      });
      pending.set(key, query);
      return query;
    }

    async function fill() {
      // Retry once if a withdrawal or Refresh invalidated the in-flight read.
      for (let attempt = 0; attempt < 2; attempt++) {
        const start = revision;
        const page = await readOnce();
        if (start === revision) return { page, loadedAt: Date.now() };
      }
      throw new PageInvalidated();
    }

    const cached = unstable_cache(fill, [tag, key], { revalidate, tags: [tag] });
    try {
      const snapshot = await cached();
      // After a quiet period, join the background refresh instead of serving old data.
      return Date.now() - snapshot.loadedAt > maxAgeMs ? await fill() : snapshot;
    } catch (error) {
      if (!(error instanceof PageInvalidated)) throw error;
      // Do not repopulate a cleared cache with the live fallback.
      return { page: await readOnce(), loadedAt: Date.now() };
    }
  }

  return { read, invalidate };
}

export const purchaseTabs = tabCache('first-purchase-page');
// The homepage map keeps its last counts when a visitor refreshes a search.
export const budgetMap = tabCache('budget-map');
// Used by lib/landing-details.ts, which checks each home again before showing it.
export const landingPage = tabCache('landing-page', 300, 15 * 60_000);
export const developerOffers = tabCache('coop-offers');
// Clear the shared home page only after a withdrawal.
export const landingTag = 'home-page';
// Is there an earlier copy of the shared home page to keep if a read fails? The mark is stored and cleared together
// with the page, because Next clears a page by the tags of the data in it. Without an earlier copy, a page without
// homes is better than an error, and it is replaced after a minute. A build starts without one.
export async function hasLastPage(german: boolean) {
  let found = true;
  await unstable_cache(async () => { found = false; return null; }, [landingTag, german ? 'de' : 'en'],
    { revalidate: false, tags: [landingTag] })();
  return found && process.env.NEXT_PHASE !== 'phase-production-build';
}
// Tenant handovers are first come, first served. Keep the oldest usable result under 30 seconds.
export const privateTransfers = tabCache('coop-transfers', 15, 30_000);
// Which ads changed since the ranking. Every search checks the homes it shows, so an older result can only affect the count.
export const purchaseChecks = tabCache('purchase-checks', 60, 2 * 3600_000);
