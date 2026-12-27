'use client';
import { useContext } from 'react';
import { districts } from '@/lib/district-names';

import { DistrictSelect } from './DistrictSelect';
import { filtersFromParams, type FilterState, type SortOption } from '@/lib/filters';
import { FirstPaint, useFilters } from '@/lib/useFilters';

const SORT_OPTIONS: ReadonlyArray<{ value: SortOption; label: string }> = [
  { value: 'score_desc', label: 'Highest score' },
  { value: 'price_asc', label: 'Lowest price' },
  { value: 'price_desc', label: 'Highest price' },
  { value: 'date_desc', label: 'Newest first' },
  { value: 'area_desc', label: 'Largest first' },
];

export function SortField({ value, change, rental }: { value: SortOption; rental?: boolean; change: (sort: SortOption) => void }) {
  return <><label>Sort by
    <select value={rental && value === 'score_desc' ? 'date_desc' : value} onChange={event => change(event.target.value as SortOption)}>
      {SORT_OPTIONS.filter(opt => !rental || opt.value !== 'score_desc').map(opt => <option key={opt.value} value={opt.value}>{opt.label}</option>)}
    </select>
  </label>{!rental && <a className="text-xs underline" href="/buyer-check#ranking">How we rank</a>}</>;
}

export function BasicFields({ value, change }: {
  value: FilterState;
  change: (patch: Partial<FilterState>) => void;
}) {
  return <>
    <label>District
      <DistrictSelect value={value.district.includes(',') ? '' : value.district}
        onChange={e => change({ district: e.target.value })} />
    </label>
    {!value.genossenschaft && <details className="self-end text-sm">
      <summary className="cursor-pointer underline">Multiple districts{value.district.includes(',') ? ' · ' + value.district.split(',').length : ''}</summary>
      <div className="max-h-52 overflow-y-auto p-1">{districts.map((name, i) => {
        const code = String(1010 + i * 10);
        const codes = value.district.split(',').filter(Boolean);
        return <label className="flex items-center gap-2 min-h-9" key={code}><input type="checkbox" checked={codes.includes(code)}
          onChange={e => change({ district: (e.target.checked ? [...codes, code] : codes.filter(c => c !== code)).join(',') })} />
          {code} {name}</label>;
      })}</div>
    </details>}
    <label>Max price (€)
      <input type="number" min="0" step="any" placeholder="Any price" value={value.maxPrice}
        onChange={e => change({ maxPrice: e.target.value })} />
    </label>
  </>;
}

export function CashField({ value, change }: { value: FilterState; change: (patch: Partial<FilterState>) => void }) {
  return <label data-testid="max-equity-filter">{value.ltv ? 'Cash you have (€)' : 'Max equity (€)'}
    <input type="number" min="0" step="any" placeholder={value.ltv ? 'Sets your loan' : 'No limit'} value={value.maxEquity}
      onChange={e => change({ maxEquity: e.target.value })} />
  </label>;
}

const defaults = filtersFromParams(new URLSearchParams());
const additional: (keyof FilterState)[] = ['homeType', 'minRooms', 'minArea', 'minYear', 'sources', 'commissionFree', 'minEnergyClass',
  'maxUbahn', 'minFloor', 'lift', 'balcony', 'condition', 'includeIndefinitelyRented', 'includeLeasehold', 'includePriceOnRequest', 'minScore', 'ltv', 'fees', 'rate', 'belowAvgPct', 'destName', 'profile', 'showUnfinanceable'];

export function FilterBar({ open }: { open: () => void }) {
  const { update, ...fields } = useFilters();
  const preview = useContext(FirstPaint);
  const count = additional.filter(key => fields[key] !== defaults[key] && !(key === 'showUnfinanceable' && fields.ltv)).length;
  return (
    <fieldset disabled={preview} className="purchase-filters quick-filters min-w-0">
      <BasicFields value={fields} change={update} />
      <CashField value={fields} change={update} />
      <button className="open-filters" type="button" onClick={open} aria-haspopup="dialog" aria-label="Open filters">
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true">
          <path d="M3 7h3m5 0h10M3 17h10m5 0h3"/><circle cx="8.5" cy="7" r="2.5"/><circle cx="15.5" cy="17" r="2.5"/>
        </svg>
        Filters{count > 0 && <span>{count}</span>}
      </button>
      <SortField value={fields.sortBy} change={sortBy => update({ sortBy })} />
    </fieldset>
  );
}
