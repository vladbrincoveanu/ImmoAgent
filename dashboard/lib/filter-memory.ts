import { filtersFromParams, type FilterState } from './filters';

// The filters last chosen in this browser, one set per search. Nothing is sent to the server.
// A link never overwrites them: links from a listing leave out the buyer's cash and destination.
const coopFilters = /^(q|sort|bezirk|bautraeger|feature|rent|capital|(rooms|area)(_min|_max)?|(rent|capital)_max)$/;
const key = { homes: 'immo-filters-homes', coop: 'immo-filters-/coop', transfers: 'immo-filters-/coop/private' };

/** This page's address with the remembered filters, or null if there are none or the link brings its own.
 * It also runs as text before the first paint, so it cannot use anything defined outside. */
export function rememberedUrl(): string | null {
  try {
    const { pathname, search, hash } = window.location;
    const name = pathname === '/dashboard' || pathname === '/dashboard/map' ? 'homes' : pathname;
    const params = new URLSearchParams(search);
    if (Array.from(params.keys()).some(param => !param.startsWith('utm_'))) return null;
    const saved = new URLSearchParams(localStorage.getItem('immo-filters-' + name) ?? '');
    // Without a filter of its own the co-op page would reload forever.
    if (!Array.from(saved.keys()).some(param => !param.startsWith('utm_'))) return null;
    saved.forEach((value, param) => params.append(param, value));
    return pathname + '?' + params + hash;
  } catch {
    return null;
  }
}

/** Shows a returning visitor their own search at once, instead of the unfiltered page first. */
export const restoreScript = `(()=>{const url=(${rememberedUrl.toString()})();
if(url)location.pathname.startsWith('/coop')?location.replace(url):history.replaceState(null,'',url)})()`;

export function rememberFilters(search: keyof typeof key, params: URLSearchParams) {
  const chosen = new URLSearchParams();
  // A co-op address can also carry a campaign or partner tag. Those are no filters.
  params.forEach((value, param) => { if (value && (search === 'homes' || coopFilters.test(param))) chosen.append(param, value); });
  try { localStorage.setItem(key[search], chosen.toString()); }
  catch { /* Without storage the filters stay in the address only. */ }
}

/** The remembered purchase search, for leaving the co-op map, which drops the filters co-ops don't have. */
export function rememberedHomes(): FilterState | null {
  try {
    const saved = localStorage.getItem(key.homes);
    return saved ? filtersFromParams(new URLSearchParams(saved)) : null;
  } catch {
    return null;
  }
}
