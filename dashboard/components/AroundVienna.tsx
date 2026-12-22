'use client';

import { useEffect, useState } from 'react';
import type { FilterState } from '@/lib/filters';
import type { UmlandHome } from '@/lib/umland';
import { UmlandRows } from './UmlandRows';

const types = [['apartment', 'Apartments'], ['house', 'Houses']] as const;
const names = { '': 'Homes', apartment: 'Apartments', house: 'Houses' };

export function HomeTypes({ value, change }: { value: FilterState['homeType']; change: (value: FilterState['homeType']) => void }) {
  return <fieldset className="home-types">
    <legend className="sr-only">Home type</legend>
    {types.map(([type, label]) => <label key={type}>
      {/* Unticking the last type switches to the other one, so a search always has a type. */}
      <input type="checkbox" checked={value !== (type === 'house' ? 'apartment' : 'house')}
        onChange={() => change(value && value !== type ? '' : type === 'house' ? 'apartment' : 'house')} />
      {label}
    </label>)}
    {!value && <a href="#around-vienna">Homes around Vienna are below</a>}
  </fieldset>;
}

export function AroundVienna({ homeType, maxPrice, minRooms, minArea }: Pick<FilterState, 'homeType' | 'maxPrice' | 'minRooms' | 'minArea'>) {
  const query = new URLSearchParams(Object.entries({ type: homeType, maxPrice, minRooms, minArea }).filter(([, value]) => value)).toString();
  const [result, setResult] = useState<{ query: string; total: number; homes: UmlandHome[] } | { query: string; error: true }>();

  useEffect(() => {
    const controller = new AbortController();
    // Group price digits into one request, as the Vienna search does.
    const timer = setTimeout(async () => {
      try {
        const response = await fetch('/api/around-vienna?' + query, { signal: controller.signal });
        if (!response.ok) throw new Error(String(response.status));
        setResult({ query, ...await response.json() });
      } catch {
        if (!controller.signal.aborted) setResult({ query, error: true });
      }
    }, 300);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [query]);

  const current = result?.query === query ? result : undefined;
  const found = current && 'homes' in current ? current : undefined;
  return <section id="around-vienna" className={homeType === 'house' ? undefined : 'mt-12'} aria-labelledby="around-vienna-title">
    <div className="search-title">
      <h2 id="around-vienna-title">{names[homeType]} around Vienna</h2>
      {found && <span role={homeType === 'house' ? 'status' : undefined}>{found.total} {found.total === 1 ? 'home' : 'homes'}</span>}
    </div>
    <p className="mt-2 mb-4 text-sm text-neutral-600">
      Within 40 km of the centre, closest to a train station first. Only your price, rooms and size filters apply here.
    </p>
    {!current ? <p className="text-gray-500">Loading...</p>
      : !found ? <p role="alert">Couldn’t load the homes around Vienna. Please try again later.</p>
      : !found.total ? <p>No home around Vienna matches these filters.</p>
      : <>
        <UmlandRows homes={found.homes} />
        <a className="mt-4 inline-flex min-h-[44px] items-center underline underline-offset-4" href={'/around-vienna' + (query && '?' + query)}>
          Filter by train station or direct train to Praterstern
        </a>
      </>}
  </section>;
}
