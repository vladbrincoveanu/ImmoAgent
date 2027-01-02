import type { Db } from 'mongodb';
import { after } from 'next/server';
import { setTimeout as wait } from 'node:timers/promises';
import { type BudgetCounts, budgetStep, maxBudget, minBudget } from './budget-steps';
import { budgetMap } from './default-tab-cache';
import { rankedPurchases } from './ranked-purchases';

let retryAfter = 0;
const refreshSeconds = 15 * 60;
const maxAgeSeconds = 12 * 3600;

// Use the dashboard's rules, so each count agrees with the search it opens. Either can lag behind new ads.
export async function countHomes(db: Db): Promise<BudgetCounts> {
  const { rows } = await rankedPurchases(db, new URLSearchParams({ max_price: String(maxBudget), sort: 'price_asc' }));
  const counts: BudgetCounts = {};
  for (const row of rows) {
    const steps = counts[row.bezirk ?? ''] ??= Array((maxBudget - minBudget) / budgetStep + 1).fill(0);
    const step = Math.max(0, Math.ceil((row.package_eur - minBudget) / budgetStep));
    steps[step]++;
  }
  return counts;
}

// A page shared by all visitors waits for the count. Without one, the last page stays, if there is one.
export async function sharedCounts(db: Db, hasLastPage: boolean) {
  try {
    const { page } = await budgetMap.read('counts', () => countHomes(db),
      { revalidate: refreshSeconds, maxAgeMs: maxAgeSeconds * 1000 });
    return Object.keys(page).length ? page : null;
  } catch (error) {
    // Next.js keeps the last page when a renewal throws. Returning here would replace it with one without counts.
    if (hasLastPage) throw error;
    console.error('[/] Could not count homes by budget', error);
    return null;
  }
}

// The page never waits long for a citywide count. A slow first read finishes after
// the response and fills the cache for the next visitor.
export async function budgetCounts(db: Db) {
  const count = async () => {
    // Do not let every visitor restart a citywide read that just failed.
    if (Date.now() < retryAfter) throw new Error('Counting failed in the last five minutes');
    return countHomes(db).catch(error => { retryAfter = Date.now() + 300000; throw error; });
  };
  const read = (seconds: number) => budgetMap.read('counts', count,
    { revalidate: seconds, maxAgeMs: seconds * 1000 });
  const snapshot = read(maxAgeSeconds).catch(error => {
    console.error('[/] Could not count homes by budget', error);
    return null;
  });
  after(async () => {
    const current = await snapshot;
    if (current && Date.now() - current.loadedAt > refreshSeconds * 1000) await read(refreshSeconds);
  });
  const ready = await Promise.race([snapshot, wait(500, null)]);
  return ready && Object.keys(ready.page).length ? ready.page : null;
}
