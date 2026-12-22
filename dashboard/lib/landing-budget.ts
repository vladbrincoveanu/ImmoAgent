import type { Db } from 'mongodb';
import { after } from 'next/server';
import { setTimeout as wait } from 'node:timers/promises';
import { type BudgetCounts, budgetStep, maxBudget, minBudget } from './budget-steps';
import { budgetMap } from './default-tab-cache';
import { COLLECTIONS } from './listing-queries';
import { PHOTO_QUERY } from './listing-photo';
import { purchasePreferences } from './purchase-listing-query';
import { packageStages } from './purchase-package';
import { purchaseInventoryStages } from './purchase-quality';
import { recentlySlow, rememberSlow, standardScoreStages } from './ranked-purchases';

const refreshSeconds = 15 * 60;
const maxAgeSeconds = 12 * 3600;

// Use the dashboard's rules, so each count agrees with the search it opens. Either can lag behind new ads.
export async function countHomes(db: Db): Promise<BudgetCounts> {
  const search = new URLSearchParams();
  const rows = await db.collection(COLLECTIONS.LISTINGS).aggregate<{
    _id: { district: string | null; step: number }; homes: number;
  }>([
    ...purchaseInventoryStages(search, { $and: [
      { title: { $nin: [null, ''] } }, { price_total: { $lte: maxBudget } }, PHOTO_QUERY, ...purchasePreferences(search),
    ] }),
    ...packageStages(),
    ...standardScoreStages,
    { $match: { package_eur: { $gt: 0, $lte: maxBudget } } },
    { $group: {
      _id: { district: '$bezirk', step: { $max: [0, { $ceil: { $divide: [{ $subtract: ['$package_eur', minBudget] }, budgetStep] } }] } },
      homes: { $sum: 1 },
    } },
  ], { signal: AbortSignal.timeout(50_000), allowDiskUse: true }).toArray();
  const counts: BudgetCounts = {};
  for (const { _id: { district, step }, homes } of rows) {
    const steps = counts[district ?? ''] ??= Array((maxBudget - minBudget) / budgetStep + 1).fill(0);
    steps[step] += homes;
  }
  return counts;
}

// The page never waits long for a citywide count. A slow first read finishes after
// the response and fills the cache for the next visitor.
export async function budgetCounts(db: Db) {
  const count = async () => {
    // Do not let every visitor restart a citywide read that just failed.
    if (recentlySlow('budget-map')) throw new Error('Counting failed in the last five minutes');
    return countHomes(db).catch(error => { rememberSlow('budget-map'); throw error; });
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
