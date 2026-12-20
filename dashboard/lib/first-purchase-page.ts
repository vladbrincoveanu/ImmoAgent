import { purchaseTabs } from './default-tab-cache';
import { INVALIDATION_HEADER, type PurchasePage } from './dashboard-snapshot';
import { DEFAULT_PROFILE } from './profile';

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
  purchaseTabs.invalidate();
  return { [INVALIDATION_HEADER]: String(Date.now()) };
}

export function firstPurchasePage(limit: number, financeableOnly: boolean, load: () => Promise<PurchasePage>) {
  return purchaseTabs.read(limit + (financeableOnly ? '-financeable' : '-all'), load);
}
