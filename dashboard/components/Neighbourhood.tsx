'use client';

import { useState } from 'react';
import { initialPriority, limits, neighbourhoodFit, priorities, type Priority } from '@/lib/neighbourhood';
import type { Places, Transit } from '@/lib/types';
import { TransitDistances, displayDistance } from './TransitDistances';

interface Props {
  places?: Places | null;
  transit?: Transit | null;
  profile?: string | null;
}

export function AreaSummary({ places, transit, profile }: Props) {
  if (!places || !transit) return null;
  const { summary } = neighbourhoodFit(places, transit, initialPriority(profile));
  return (
    <span data-testid="area-summary" className="mb-1 flex items-start gap-1.5 text-sm font-medium leading-snug text-neutral-900">
      <svg aria-hidden="true" className="mt-0.5 shrink-0" width="15" height="15" viewBox="0 0 20 20" fill="none"
        stroke="#21655c" strokeWidth="1.7" strokeLinejoin="round">
        <circle cx="10" cy="10" r="8.5" /><path d="m14 6-2.5 5.5L6 14l2.5-5.5z" />
      </svg>
      {summary}
    </span>
  );
}

// Builder cards link directly to the ad. Keep this control outside that link
// and only render the breakdown for offers the visitor chooses to expand.
export function CoopNeighbourhood({ places, transit }: Props) {
  const [open, setOpen] = useState(false);
  if (!places || !transit) return null;
  return (
    <div className="coop-local">
      <button type="button" className="w-full text-left text-sm" aria-expanded={open} onClick={() => setOpen(!open)}>
        <span className="flex items-center justify-between gap-2 font-medium">
          {open ? 'Hide neighborhood' : 'Neighborhood'}
          <svg aria-hidden="true" width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor"
            strokeWidth="1.5" className={open ? 'rotate-180' : ''}><path d="m3 6 5 5 5-5" /></svg>
        </span>
        {!open && <AreaSummary places={places} transit={transit} />}
      </button>
      {open && <Neighbourhood places={places} transit={transit} />}
    </div>
  );
}

export function PlaceCredit() {
  return <a className="text-xs text-neutral-600 underline underline-offset-2"
    href="https://www.wien.gv.at/stadtplanung/geoportal" target="_blank" rel="noopener noreferrer">
    Places · Stadt Wien · CC BY 4.0
  </a>;
}

const labels = {
  park: 'Park', pharmacy: 'Pharmacy', primary_school: 'Public primary school', playground: 'Playground',
};
const rows = { daily: ['park', 'pharmacy'], kids: ['primary_school', 'playground', 'park'], transit: [] } as const;

function NightRoadNoise({ range }: { range?: [number, number] | null }) {
  if (range === undefined) return null;
  return (
    <div className="mt-3 text-neutral-700">
      {range && <>
        <p className="font-semibold text-neutral-900">Road noise at night · {range[0]}–{range[1]} dB</p>
        <p>The 2022 map models outdoor road noise from 22:00 to 06:00 (Lnight). The range covers 49 points
          within 20 m of the entrance. Indoor levels depend on the floor, windows and which way the flat faces.</p>
        <p className="mt-1 text-xs">Datenquelle: <a className="underline" href="https://www.laerminfo.at/"
          target="_blank" rel="noopener noreferrer">www.laerminfo.at</a> · Adapted under{' '}
          <a className="underline" href="https://creativecommons.org/licenses/by/4.0/"
            target="_blank" rel="noopener noreferrer">CC BY 4.0</a></p>
      </>}
      <a className="inline-block py-1 underline underline-offset-2" href="https://maps.laerminfo.at/#/cstrasse22_nacht/bgrau/a-/"
        target="_blank" rel="noopener noreferrer">Road noise map</a>
    </div>
  );
}

export function Neighbourhood({ places, transit, profile, detailPage, addressShown, roadNoise }: Props & {
  roadNoise?: [number, number] | null;
  detailPage?: boolean;
  addressShown?: boolean;
}) {
  const [priority, setPriority] = useState<Priority>(initialPriority(profile));
  const variant = detailPage ? 'listing' : 'detail';
  const Heading = detailPage ? 'h2' : 'h3';
  if (!places || !transit) return (
    <section aria-label="Neighborhood" className="border-y border-neutral-200 py-3 text-sm text-neutral-700">
      <Heading className="font-semibold text-neutral-900">Neighborhood</Heading>
      <p>Ask for the nearest cross street to check local services and transport.</p>
      <TransitDistances transit={transit} variant={variant} />
      <NightRoadNoise range={roadNoise} />
    </section>
  );

  const fit = neighbourhoodFit(places, transit, priority);
  const approximate = transit.origin !== 'exact';
  return (
    <section aria-label="Neighborhood" className="border-y border-neutral-200 py-4 text-sm text-neutral-900">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Heading className="text-base font-semibold">Neighborhood</Heading>
        <div role="group" aria-label="Neighborhood priority" className="flex flex-wrap gap-0.5 rounded-lg bg-neutral-100 p-1">
          {(Object.keys(priorities) as Priority[]).map(key => (
            <button type="button" key={key} aria-pressed={key === priority} onClick={() => setPriority(key)}
              className="rounded-md px-2 py-2 text-xs font-medium text-neutral-600 aria-pressed:bg-[var(--p-card)] aria-pressed:text-[var(--p-ink)] aria-pressed:shadow-sm">
              {priorities[key]}
            </button>
          ))}
        </div>
      </div>
      <div aria-live="polite" className="my-3 border-l-2 border-[var(--p-positive)] pl-3">
        {approximate && !addressShown && <p className="text-xs text-neutral-600">{transit.origin === 'street' ? 'Street estimate' : 'Approximate pin'} · Confirm the address</p>}
        <p className="text-lg font-semibold leading-tight">{fit.verdict}</p>
        <p className="mt-1 text-neutral-700">{fit.summary}</p>
      </div>
      <TransitDistances transit={transit} variant={variant}>
        {rows[priority].map(key => (
          <span key={key} className="flex items-baseline gap-2">
            <span className="w-[var(--distance-label-width,4rem)] shrink-0 text-xs text-neutral-600">{labels[key]}</span>
            <span className="min-w-0 break-words">{places[key].name}</span>
            <span className="ml-auto whitespace-nowrap font-medium tabular-nums">{displayDistance(places[key].distance_m, approximate)}</span>
          </span>
        ))}
      </TransitDistances>
      {!detailPage && <PlaceCredit />}
      <p className="mt-3 text-neutral-700">{fit.tip}</p>
      <NightRoadNoise range={roadNoise} />
      <details className="mt-2 text-xs leading-relaxed text-neutral-600">
        <summary className="w-fit cursor-pointer font-medium">What counts as nearby?</summary>
        <p className="mt-1">Our cutoffs are {limits.park} m for parks and playgrounds, {limits.pharmacy} m for pharmacies,
          {' '}{limits.primary_school} m for public primary schools, {limits.metro} m for the U-Bahn, {limits.tram} m for trams and {limits.bus} m for buses.</p>
        <p>Good means all three checks pass. Daily life counts any nearby transit stop. We compare straight-line distances
          before display rounding. Paths, entrances and places outside Vienna can change the picture.</p>
      </details>
    </section>
  );
}
