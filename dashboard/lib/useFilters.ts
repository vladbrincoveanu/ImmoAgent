'use client';

import { createContext, useCallback, useContext, useEffect, useMemo } from 'react';
import { usePathname, useSearchParams } from 'next/navigation';
import { validateObjectId } from './validators';
import { filtersFromParams, paramsFromFilters, type FilterState, type Requirements } from './filters';
import { rememberFilters, rememberedUrl } from './filter-memory';

// Next leaves everything that reads the URL out of a shared page's HTML. The first paint
// shows the unfiltered page, so it reads this empty search instead.
export const FirstPaint = createContext(false);
const unfiltered = new URLSearchParams();
export function useSearch(): Pick<URLSearchParams, 'get' | 'forEach' | 'size'> {
  // Never changes while mounted, so the order of hooks stays the same.
  return useContext(FirstPaint) ? unfiltered : useSearchParams();
}

export function useFilters() {
  const pathname = usePathname();
  const params = useSearch();
  const state = useMemo(() => filtersFromParams(params, pathname), [params, pathname]);

  const update = useCallback((patch: Partial<FilterState>) => {
    // A second control can fire before React renders the first change. The
    // history API updates the URL synchronously and keeps Back/Forward working.
    const { pathname, search } = window.location;
    const params = new URLSearchParams(search);
    const current = filtersFromParams(params, pathname);
    const query = paramsFromFilters({ ...current, ...patch });
    // The co-op map has a rent limit and fewer filters, so switching to or from it is no new purchase search.
    // Neither is applying a link's filters unchanged. Applying none at all is a reset.
    const changed = query.toString() !== paramsFromFilters(current).toString();
    if (!current.genossenschaft && !query.has('genossenschaft') && (changed || !query.size)) rememberFilters('homes', query);
    const focus = validateObjectId(params.get('focus'));
    if (pathname === '/dashboard/map' && focus && query.get('genossenschaft') === params.get('genossenschaft')) {
      query.set('focus', focus);
    }
    const next = query.size ? `${pathname}?${query}` : pathname;
    if (next !== pathname + search) window.history.pushState(null, '', next);
  }, []);

  return { ...state, update };
}

/** Brings the remembered search back after a move within the site. A full page load already has it from restoreScript. */
export function useRememberedFilters() {
  useEffect(() => {
    const url = rememberedUrl();
    if (url) window.history.replaceState(null, '', url);
  }, []);
}

function listingUrl(id?: string) {
  const { pathname, search } = window.location;
  const params = new URLSearchParams(search);
  if (id) params.set('listing', id);
  else params.delete('listing');
  return params.size ? `${pathname}?${params}` : pathname;
}

/** The opened listing is part of the URL, so browser Back closes it and a reload keeps it open. */
export function useOpenListing() {
  const id = useSearch().get('listing');
  const open = useCallback((listing: string) => {
    window.history.pushState({ openedListing: true }, '', listingUrl(listing));
  }, []);
  const close = useCallback(() => {
    // Leave a visitor who arrived on the open listing on this page.
    if (window.history.state?.openedListing) window.history.back();
    else window.history.replaceState(null, '', listingUrl());
  }, []);
  // The ID becomes part of a request path.
  return { id: id && /^[\w-]{1,64}$/.test(id) ? id : null, open, close };
}

// Keep the list and map requests stable when unrelated URL preferences change.
export function useHomeRequirements({
  minRooms, minArea, minYear, minFloor, lift, balcony, condition, maxUbahn, commissionFree, minEnergyClass, sources, includeIndefinitelyRented, includeLeasehold,
  includePriceOnRequest,
}: Requirements): Requirements {
  return useMemo(() => ({
    minRooms, minArea, minYear, minFloor, lift, balcony, condition, maxUbahn, commissionFree, minEnergyClass, sources, includeIndefinitelyRented, includeLeasehold,
    includePriceOnRequest,
  }), [minRooms, minArea, minYear, minFloor, lift, balcony, condition, maxUbahn, commissionFree, minEnergyClass, sources, includeIndefinitelyRented, includeLeasehold,
    includePriceOnRequest]);
}
