'use client';

import { useCallback, useMemo } from 'react';
import { useSearchParams } from 'next/navigation';
import { filtersFromParams, paramsFromFilters, type FilterState } from './filters';

export function useFilters() {
  const params = useSearchParams();
  const state = useMemo(() => filtersFromParams(params), [params]);

  const update = useCallback((patch: Partial<FilterState>) => {
    // A second control can fire before React renders the first change. The
    // history API updates the URL synchronously and keeps Back/Forward working.
    const { pathname, search } = window.location;
    const current = filtersFromParams(new URLSearchParams(search));
    const query = paramsFromFilters({ ...current, ...patch }).toString();
    const next = query ? `${pathname}?${query}` : pathname;
    if (next !== pathname + search) window.history.pushState(null, '', next);
  }, []);

  return { ...state, update };
}
