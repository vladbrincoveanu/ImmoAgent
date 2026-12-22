'use client';

import { createContext, useCallback, useContext, useMemo } from 'react';
import { usePathname, useSearchParams } from 'next/navigation';
import { validateObjectId } from './validators';
import { filtersFromParams, paramsFromFilters, type FilterState, type Requirements } from './filters';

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
    const focus = validateObjectId(params.get('focus'));
    if (pathname === '/dashboard/map' && focus && query.get('genossenschaft') === params.get('genossenschaft')) {
      query.set('focus', focus);
    }
    const next = query.size ? `${pathname}?${query}` : pathname;
    if (next !== pathname + search) window.history.pushState(null, '', next);
  }, []);

  return { ...state, update };
}

// Keep the list and map requests stable when unrelated URL preferences change.
export function useHomeRequirements({
  minRooms, minArea, minYear, commissionFree, minEnergyClass, sources, includeIndefinitelyRented, includeLeasehold,
  includePriceOnRequest,
}: Requirements): Requirements {
  return useMemo(() => ({
    minRooms, minArea, minYear, commissionFree, minEnergyClass, sources, includeIndefinitelyRented, includeLeasehold,
    includePriceOnRequest,
  }), [minRooms, minArea, minYear, commissionFree, minEnergyClass, sources, includeIndefinitelyRented, includeLeasehold,
    includePriceOnRequest]);
}
