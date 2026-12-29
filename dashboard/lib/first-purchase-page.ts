import { landingPage, purchaseTabs } from './default-tab-cache';
import { BUYER_VERSION, INVALIDATION_HEADER, type PurchasePage } from './dashboard-snapshot';
import { DEFAULT_PROFILE } from './profile';

// Refresh targets the same default page, but the route reads it live before invalidating it.
export function isDefaultPurchasePage(params: URLSearchParams) {
  return [...params].every(([key, value]) =>
    (key === 'ranking' && value === 'location') ||
    (key === 'sort' && value === 'score_desc') ||
    (key === 'profile' && value === DEFAULT_PROFILE) ||
    (key === 'limit' && (value === '20' || value === '40')) ||
    (key === 'unfinanceable' && value === 'false') ||
    ((key === 'offset' || key === 'min_score') && value === '0') ||
    (key === 'refresh' && value === '1'));
}

export function invalidatePurchasePages() {
  purchaseTabs.invalidate();
  landingPage.invalidate();
  return { [INVALIDATION_HEADER]: String(Date.now()) };
}

export function firstPurchasePage(limit: number, financeableOnly: boolean, load: () => Promise<PurchasePage>, ranked = false) {
  return purchaseTabs.read((ranked ? BUYER_VERSION + '-' : '') + limit + (financeableOnly ? '-financeable' : '-all'), load);
}
