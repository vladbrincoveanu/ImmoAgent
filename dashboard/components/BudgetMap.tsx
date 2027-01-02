'use client';

import { type CSSProperties, type ReactNode, useState } from 'react';
import { type BudgetCounts, budgetStep, homesWithin, maxBudget, minBudget, priceSteps, startBudget } from '@/lib/budget-steps';
import { districts } from '@/lib/district-names';
import { rememberFilters } from '@/lib/filter-memory';
import { freeListings } from '@/lib/site';
import { DistrictSelect } from './DistrictSelect';
import { districtLabel, districtName, useDistrictPaths } from './useDistrictPaths';

const postcodes = districts.map((_, i) => String(1010 + i * 10));
const marks = [100_000, 250_000, 500_000, 750_000, 1_000_000];
const center = districtLabel('1010');
// Plain rgb: Chrome paints bright red halfway through an SVG fill transition to a color-mix().
const shade = (share: number) => `rgb(${[234, 100, 88].map(c => Math.round(c + (255 - c) * share))})`;
const across = (euros: number) => (euros - minBudget) / (maxBudget - minBudget);

function searchFor(district: string, budget: number) {
  const search = new URLSearchParams();
  if (district) search.set('district', district);
  search.set('max_price', String(budget));
  return search;
}

export function BudgetMap({ counts, german: de = false, children }: {
  counts: BudgetCounts | null; german?: boolean; children?: ReactNode;
}) {
  const [budget, setBudget] = useState(startBudget);
  const [district, setDistrict] = useState('');
  const [pointed, setPointed] = useState('');
  // Always the same order: moving a shape under the pointer would restart its animation.
  const paths = useDistrictPaths('');
  const number = (n: number) => n.toLocaleString(de ? 'de-DE' : 'en-GB');
  const money = (n: number) => de ? number(n) + ' €' : '€' + number(n);
  const flats = (n: number) => number(n) + (de ? (n === 1 ? ' Wohnung' : ' Wohnungen') : n === 1 ? ' home' : ' homes');

  // One scale for every budget, so raising it can only brighten the map.
  const most = counts ? Math.max(1, ...postcodes.map(id => homesWithin(counts, maxBudget, id))) : 0;
  const homes = counts && homesWithin(counts, budget, district);
  const reached = counts && postcodes.filter(id => homesWithin(counts, budget, id)).length;
  const steps = counts && priceSteps(counts, district);
  const tallest = steps && Math.max(1, ...steps);
  const shown = pointed || district;

  return (
    <section className="budget" id="search">
      <div className="wrap">
        <div className="budget-pitch">
          <h1>{de ? 'Wo in Wien kaufst du für' : 'Where can you buy in Vienna for'} <b>{money(budget)}?</b></h1>
          <p>{de
            ? 'Stell dein Budget ein und öffne einen Bezirk. Bei jeder Wohnung siehst du den Preisverlauf, das nötige Eigenkapital und die geschätzte Kreditrate.'
            : 'Set your budget and open a district. Each home shows its past asking prices, the cash you need up front and an estimated loan payment.'}</p>
        </div>

        <form role="search" aria-label={de ? 'Wohnungen kaufen' : 'Homes for sale'} action="/dashboard"
          onSubmit={event => {
            event.preventDefault();
            const search = searchFor(district, budget);
            // The preset budget is no choice of the visitor's own.
            if (district || budget !== startBudget) rememberFilters('homes', search);
            location.assign('/dashboard?' + search);
          }}>
          <div className="budget-ruler" style={{ '--at': across(budget) } as CSSProperties}>
            <label htmlFor="budget">{de ? 'Dein Budget' : 'Your budget'}{steps && <span aria-hidden="true">{de ? 'Balken: Angebote je Preis' : 'Bars show homes at each price'}</span>}</label>
            <div className="budget-steps" aria-hidden="true">
              {Array.from({ length: (maxBudget - minBudget) / budgetStep + 1 }, (_, i) => {
                const price = minBudget + i * budgetStep;
                return <i key={price} data-in={price <= budget || undefined}
                  style={{ height: steps ? `max(3px, ${steps[i] / tallest! * 100}%)` : marks.includes(price) ? '46%' : '24%' }} />;
              })}
            </div>
            <input id="budget" name="max_price" type="range" min={minBudget} max={maxBudget} step={budgetStep} value={budget}
              aria-valuetext={money(budget) + (homes == null ? '' : ', ' + flats(homes))}
              onChange={event => setBudget(Number(event.target.value))} />
            <div className="budget-marks" aria-hidden="true">
              {marks.map(price => <span key={price} style={{ '--at': across(price) } as CSSProperties}>
                {price === maxBudget ? (de ? '1 Mio. €' : '€1m') : de ? price / 1000 + '.000 €' : `€${price / 1000}k`}</span>)}
            </div>
          </div>
          <div className="budget-go">
            <label>
              <span>{de ? 'Bezirk' : 'District'}</span>
              <DistrictSelect name="district" value={district} onChange={event => setDistrict(event.target.value)}
                allLabel={de ? 'Alle Bezirke' : 'All districts'} />
            </label>
            {/* Only promise a number the free search shows in full. */}
            <button type="submit">{homes && homes <= freeListings
              ? (de ? <>{number(homes)} <span>{homes === 1 ? 'Wohnung ' : 'Wohnungen '}</span>ansehen</> : 'Show ' + flats(homes))
              : (de ? 'Wohnungen ansehen' : 'Show homes')}</button>
          </div>
        </form>

        <figure className="budget-map">
          <div className="budget-canvas">
            {/* The district select above offers the same choice by keyboard. */}
            {!!paths?.length && <svg viewBox="-8 -8 1016 794" aria-hidden="true" onPointerLeave={() => setPointed('')}>
              {paths.map(({ id, d }) => {
                const { number: label, x, y } = districtLabel(id);
                const fit = counts ? homesWithin(counts, budget, id) : 0;
                return <a key={id} href={'/dashboard?' + searchFor(id, budget)} tabIndex={-1}
                  onClick={() => rememberFilters('homes', searchFor(id, budget))}
                  onPointerEnter={() => setPointed(id)}
                  style={{ '--far': Math.hypot(x - center.x, y - center.y) } as CSSProperties}>
                  {/* A square root keeps the small inner districts readable beside Favoriten and Donaustadt. */}
                  <path d={d} style={fit ? { fill: shade(Math.sqrt(fit / most)) } : undefined} />
                  <text x={x} y={y} className={fit ? 'on-light' : undefined}>{label}</text>
                </a>;
              })}
              {shown && <path className="budget-outline" d={paths.find(path => path.id === shown)?.d} />}
            </svg>}
          </div>
          <figcaption>
            <strong>{shown
              ? <>{districtLabel(shown).number}. {districtName(shown)}{counts && <span>{flats(homesWithin(counts, budget, shown))}</span>}</>
              : homes != null
                ? (de ? <>{flats(homes)}<span>in {reached} {reached === 1 ? 'Bezirk' : 'Bezirken'}</span></> : <>{flats(homes)}<span>in {reached} {reached === 1 ? 'district' : 'districts'}</span></>)
                : (de ? '23 Bezirke' : '23 districts')}</strong>
            {counts && <span className="budget-key"><span>0</span><i aria-hidden="true" /><span>{number(most)}</span></span>}
            <span>{de ? 'Wähl einen Bezirk für die Angebote.' : 'Pick a district to open its homes.'}</span>
          </figcaption>
        </figure>

        <div className="budget-terms">{children}</div>
      </div>
    </section>
  );
}
