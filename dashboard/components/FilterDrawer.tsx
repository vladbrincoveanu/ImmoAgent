'use client';

import { useEffect, useRef, useState } from 'react';
import { filtersFromParams, type FilterState } from '@/lib/filters';
import { useFilters } from '@/lib/useFilters';
import { ProfileSelector } from './ProfileSelector';
import { BasicFields, SortField } from './FilterBar';
import { LtvFilter, FeesFilter } from './LtvFilter';
import { HomeRequirements } from './HomeRequirements';
import { HomeTypes } from './MoreHomes';
import { CommuteFilter } from './CommuteFilter';

export function FilterDrawer({ onClose, homeTypes }: { onClose: () => void; homeTypes?: boolean }) {
  const { update, ...filters } = useFilters();
  const [draft, setDraft] = useState(filters);
  const dialog = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    const element = dialog.current!;
    element.showModal();
    return () => element.close();
  }, []);

  function change(patch: Partial<FilterState>) {
    setDraft(current => ({ ...current, ...patch }));
  }

  return (
    <dialog ref={dialog} aria-labelledby="filter-title" onCancel={onClose}
      onClick={event => { if (event.target === dialog.current) onClose(); }}
      className="search-sheet">
      <form onSubmit={event => {
        event.preventDefault();
        update(draft);
        onClose();
      }}>
        <div className="sheet-heading">
          <h2 id="filter-title">Filters</h2>
          <button type="button" onClick={onClose} aria-label="Close">
            <svg width="20" height="20" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2" aria-hidden="true">
              <path d="M5 5l14 14M5 19 19 5"/>
            </svg>
          </button>
        </div>
        <div className="sheet-scroll">
          <fieldset>
            <legend>{homeTypes ? 'Home' : 'Apartment'}</legend>
            <div className="purchase-filters">
              {homeTypes && <HomeTypes value={draft.homeType} change={homeType => change({ homeType })} />}
              <BasicFields value={draft} change={change} />
              <HomeRequirements value={draft} change={change} />
              {!draft.genossenschaft && <label>Min score
                <input type="number" min="0" max="100" step="any" value={draft.minScore}
                  onChange={e => change({ minScore: e.target.value })} />
              </label>}
            </div>
          </fieldset>
          {!draft.genossenschaft && <fieldset>
            <legend>Financing</legend>
            <div className="purchase-filters">
              <LtvFilter value={draft.ltv} change={ltv => change({ ltv })} />
              <label data-testid="max-equity-filter">{draft.ltv ? 'Max cash (€)' : 'Max equity (€)'}
                <input type="number" min="0" step="any" placeholder="No limit" value={draft.maxEquity}
                  onChange={e => change({ maxEquity: e.target.value })} />
              </label>
              <FeesFilter value={draft.fees} change={fees => change({ fees })} />
              <label>Interest rate (%)
                <input type="number" min="0" step="any" value={draft.rate} onChange={e => change({ rate: e.target.value })} />
              </label>
              <label data-testid="below-avg-filter" className="col-span-full">Below district average (%)
                <input type="number" min="0" max="100" step="any" placeholder="Any" value={draft.belowAvgPct}
                  onChange={e => change({ belowAvgPct: e.target.value })} />
              </label>
              {!draft.ltv && <label className="flex items-center gap-2 col-span-full">
                <input type="checkbox" checked={draft.showUnfinanceable}
                  onChange={e => change({ showUnfinanceable: e.target.checked })} />
                Show unfinanceable listings
              </label>}
            </div>
          </fieldset>}
          <fieldset>
            <legend>Preferences</legend>
            <div className="purchase-filters">
              <CommuteFilter destName={draft.destName} maxCommute={draft.maxCommute}
                onDestChange={(destName, destLat, destLon) => change({ destName, destLat, destLon,
                  ...(!destName && { maxCommute: '', includeUnknownWalk: false }) })}
                onMaxChange={maxCommute => change({ maxCommute })} />
              {!draft.genossenschaft && <div className="col-span-full">
                <ProfileSelector value={draft.profile} sortBy={draft.sortBy} onChange={profile => change({ profile })} />
              </div>}
              <div className="col-span-full">
                <SortField rental={draft.genossenschaft} value={draft.sortBy} change={sortBy => change({ sortBy })} />
              </div>
            </div>
          </fieldset>
        </div>
        <div className="sheet-footer">
          <button type="button" onClick={() => setDraft({ ...filtersFromParams(new URLSearchParams()),
            genossenschaft: draft.genossenschaft })}>Reset</button>
          <button type="submit">Apply filters</button>
        </div>
      </form>
    </dialog>
  );
}
