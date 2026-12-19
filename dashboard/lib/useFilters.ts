'use client';

import { useCallback, useMemo } from 'react';
import { usePathname, useSearchParams } from 'next/navigation';
import { filtersFromParams, paramsFromFilters, type FilterState, type Requirements } from './filters';

export function useFilters() {
  const pathname = usePathname();
  const params = useSearchParams();
  const state = useMemo(() => filtersFromParams(params, pathname), [params, pathname]);

  const update = useCallback((patch: Partial<FilterState>) => {
    // A second control can fire before React renders the first change. The
    // history API updates the URL synchronously and keeps Back/Forward working.
    const { pathname, search } = window.location;
    const current = filtersFromParams(new URLSearchParams(search), pathname);
    const query = paramsFromFilters({ ...current, ...patch }).toString();
    const next = query ? `${pathname}?${query}` : pathname;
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
