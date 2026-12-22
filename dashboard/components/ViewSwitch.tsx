'use client';

import Link from 'next/link';
import { coopListSearch, paramsFromFilters } from '@/lib/filters';
import { useFilters } from '@/lib/useFilters';

/** The list and the map are two views of one search. */
export function ViewSwitch({ view }: { view: 'list' | 'map' }) {
  const filters = useFilters();
  const link = (path: string, params: URLSearchParams) => params.size ? `${path}?${params}` : path;
  const search = paramsFromFilters(filters);
  // Co-op flats have their own list with other filter names.
  const list = filters.genossenschaft ? link('/coop', coopListSearch(filters)) : link('/dashboard', search);
  return (
    <nav className="view-switch" aria-label="View">
      <Link href={list} aria-current={view === 'list' ? 'page' : undefined}>
        <Icon path="M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z" />List
      </Link>
      <Link href={link('/dashboard/map', search)} aria-current={view === 'map' ? 'page' : undefined}>
        <Icon path="M3 5l6-2 6 3 6-2v15l-6 2-6-3-6 2zM9 3v15M15 6v15" />Map
      </Link>
    </nav>
  );
}

function Icon({ path }: { path: string }) {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor"
      strokeWidth="1.7" strokeLinejoin="round" strokeLinecap="round" aria-hidden="true">
      <path d={path} />
    </svg>
  );
}
