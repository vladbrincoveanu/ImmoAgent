'use client';

import { useEffect, useState } from 'react';
import type { FilterState } from '@/lib/filters';
import type { UmlandHome } from '@/lib/umland';
import { UmlandCards } from './HomeCards';

const types = [['apartment', 'Apartments'], ['house', 'Houses']] as const;
const names = { '': 'Homes', apartment: 'Apartments', house: 'Houses' };

export function HomeTypes({ value, change }: { value: FilterState['homeType']; change: (value: FilterState['homeType']) => void }) {
  return <div role="group" aria-label="Home type" className="col-span-full grid grid-cols-2 gap-x-3">
    {types.map(([type, label]) => <label key={type} className="flex items-center gap-2 min-h-11 cursor-pointer">
      {/* Unticking the last type switches to the other one, so a search always has a type. */}
      <input type="checkbox" checked={value !== (type === 'house' ? 'apartment' : 'house')}
        onChange={() => change(value && value !== type ? '' : type === 'house' ? 'apartment' : 'house')} />
      {label}
    </label>)}
  </div>;
}

type Result = { query: string; around?: { total: number; homes: UmlandHome[] }; error?: true };

/** Homes outside the city, below the Vienna results. */
export function MoreHomes({ homeType, maxPrice, minRooms, minArea }:
  Pick<FilterState, 'homeType' | 'maxPrice' | 'minRooms' | 'minArea'>) {
  const query = new URLSearchParams(Object.entries({ type: homeType, maxPrice, minRooms, minArea })
    .filter(([, value]) => value)).toString();
  const [result, setResult] = useState<Result>();

  useEffect(() => {
    const controller = new AbortController();
    // Group price digits into one request, as the Vienna search does.
    const timer = setTimeout(async () => {
      try {
        const response = await fetch('/api/more-homes?' + query, { signal: controller.signal });
        if (!response.ok) throw new Error(String(response.status));
        setResult({ query, ...await response.json() });
      } catch {
        if (!controller.signal.aborted) setResult({ query, error: true });
      }
    }, 300);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [query]);

  const current = result?.query === query ? result : undefined;
  const found = current?.around;
  return <section id="around-vienna" className="more-homes" aria-labelledby="around-vienna-title">
    <h2 id="around-vienna-title">{names[homeType]} around Vienna</h2>
    {found && <span>{found.total} {found.total === 1 ? 'home' : 'homes'}</span>}
    <p className="mt-2 mb-4 text-sm text-neutral-600">
      Within 40 km of the centre, closest to a train station first. Only your price, rooms and size filters apply here.
    </p>
    {current?.error ? <p role="alert">Couldn’t load these homes. Please try again later.</p>
      : !found ? <p className="text-gray-500">Loading...</p>
      : !found.total ? <p>No home matches these filters.</p>
      : <UmlandCards homes={found.homes} />}
    <a className="mt-4 inline-flex min-h-[44px] items-center underline underline-offset-4" href={'/around-vienna' + (query && '?' + query)}>
      Filter by train station or direct train to Praterstern
    </a>
  </section>;
}
