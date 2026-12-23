'use client';

import { useEffect, useState, type ReactNode } from 'react';
import type { FilterState } from '@/lib/filters';
import type { UmlandHome } from '@/lib/umland';
import type { House } from '@/lib/vienna-houses';
import { validateDistrict } from '@/lib/validators';
import { HouseCards, UmlandCards } from './HomeCards';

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
    {!value && <a href="#vienna-houses">Houses and homes around Vienna are below</a>}
  </fieldset>;
}

type Found<T> = { total: number; homes: T[] };
type Result = { query: string; houses?: Found<House>; around?: Found<UmlandHome>; error?: true };

function Section<T>({ id, title, note, found, failed, announce, cards, href, link }: {
  id: string; title: string; note: string; found?: Found<T>; failed: boolean; announce: boolean;
  cards: (homes: T[]) => ReactNode; href: string; link: string;
}) {
  return <section id={id} className="more-homes" aria-labelledby={id + '-title'}>
    <h2 id={id + '-title'}>{title}</h2>
    {found && <span role={announce ? 'status' : undefined}>{found.total} {found.total === 1 ? 'home' : 'homes'}</span>}
    <p className="mt-2 mb-4 text-sm text-neutral-600">{note}</p>
    {failed ? <p role="alert">Couldn’t load these homes. Please try again later.</p>
      : !found ? <p className="text-gray-500">Loading...</p>
      : !found.total ? <p>No home matches these filters.</p>
      : cards(found.homes)}
    <a className="mt-4 inline-flex min-h-[44px] items-center underline underline-offset-4" href={href}>{link}</a>
  </section>;
}

export function MoreHomes({ homeType, district, maxPrice, minRooms, minArea }:
  Pick<FilterState, 'homeType' | 'district' | 'maxPrice' | 'minRooms' | 'minArea'>) {
  // Saved searches can use 2 or 02 instead of 1020.
  const query = new URLSearchParams(Object.entries({ type: homeType, district: validateDistrict(district) ?? '', maxPrice, minRooms, minArea })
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
  const shared = { failed: !!current?.error, announce: homeType === 'house' };
  const search = query && '?' + query;
  return <>
    {homeType !== 'apartment' && <Section {...shared} id="vienna-houses" title="Vienna houses" found={current?.houses}
      note="Lowest price first, without a score. Your district, price, rooms and size filters apply here."
      cards={houses => <HouseCards houses={houses} />} href={'/vienna-houses' + (current?.houses?.total === 0 ? '' : search)} link="Open the full list of Vienna houses" />}
    <Section {...shared} id="around-vienna" title={names[homeType] + ' around Vienna'} found={current?.around}
      note="Within 40 km of the centre, closest to a train station first. Only your price, rooms and size filters apply here."
      cards={homes => <UmlandCards homes={homes} />} href={'/around-vienna' + search}
      link="Filter by train station or direct train to Praterstern" />
  </>;
}
