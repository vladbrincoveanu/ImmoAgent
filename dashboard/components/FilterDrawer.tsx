'use client';

import { useEffect, useRef, useState } from 'react';
import { filtersFromParams, paramsFromFilters, type FilterState } from '@/lib/filters';
import { rememberFilters } from '@/lib/filter-memory';
import { useFilters } from '@/lib/useFilters';
import { CashField, PriceField, SortField } from './FilterBar';
import { DistrictPicker, DistrictSelect } from './DistrictSelect';
import { LtvFilter, FeesFilter } from './LtvFilter';
import { BuildingFields, CommissionField, ExclusionFields, SizeFields, UbahnField, WebsiteFields } from './HomeRequirements';
import { HomeTypes } from './MoreHomes';
import { CommuteFilter } from './CommuteFilter';

export function FilterDrawer({ onClose, homeTypes }: { onClose: () => void; homeTypes?: boolean }) {
  const { update, ...filters } = useFilters();
  const [draft, setDraft] = useState(filters);
  const dialog = useRef<HTMLDialogElement>(null);
  const reset = useRef(false);

  useEffect(() => {
    const element = dialog.current!;
    element.showModal();
    return () => element.close();
  }, []);

  function change(patch: Partial<FilterState>) {
    setDraft(current => ({ ...current, ...patch }));
  }

  const purchase = !draft.genossenschaft;
  const fields = { value: draft, change };

  return (
    <dialog ref={dialog} aria-labelledby="filter-title" onCancel={onClose}
      onClick={event => { if (event.target === dialog.current) onClose(); }}
      className="search-sheet">
      <form onSubmit={event => {
        event.preventDefault();
        // After a reset the draft replaces the remembered search, even if this page already shows the same.
        if (reset.current && purchase) rememberFilters('homes', paramsFromFilters(draft));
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
          <fieldset className="sheet-section">
            <legend>{homeTypes ? 'Home' : 'Apartment'}</legend>
            <div className="purchase-filters">
              {homeTypes && <HomeTypes value={draft.homeType} change={homeType => change({ homeType })} />}
              <PriceField {...fields} className="col-span-full" />
              {purchase && <CommissionField {...fields} />}
              <SizeFields {...fields} />
            </div>
          </fieldset>
          <fieldset className="sheet-section">
            <legend>Location</legend>
            <div className="purchase-filters">
              {purchase ? <DistrictPicker value={draft.district} change={district => change({ district })} />
                : <label className="col-span-full">District
                  {/* The co-op map filters by one district and ignores a longer choice. */}
                  <DistrictSelect value={draft.district.includes(',') ? '' : draft.district} onChange={event => change({ district: event.target.value })} />
                </label>}
              {purchase && <UbahnField {...fields} />}
              <CommuteFilter destName={draft.destName} maxCommute={draft.maxCommute}
                onDestChange={(destName, destLat, destLon) => change({ destName, destLat, destLon,
                  ...(!destName && { maxCommute: '', includeUnknownWalk: false }) })}
                onMaxChange={maxCommute => change({ maxCommute })} />
            </div>
          </fieldset>
          {purchase && <>
            <fieldset className="sheet-section">
              <legend>Building</legend>
              <div className="purchase-filters"><BuildingFields {...fields} /></div>
            </fieldset>
            <fieldset className="sheet-section">
              <legend>Financing</legend>
              <div className="purchase-filters">
                <CashField {...fields} />
                <LtvFilter value={draft.ltv} change={ltv => change({ ltv })} />
                <FeesFilter value={draft.fees} change={fees => change({ fees })} />
                <label>Interest rate (%)
                  <input type="number" min="0" step="any" value={draft.rate} onChange={e => change({ rate: e.target.value })} />
                </label>
                <label data-testid="below-avg-filter" className="col-span-full">Below district median asking price per m² (%)
                  <input type="number" min="0" max="100" step="any" placeholder="Any" value={draft.belowAvgPct}
                    onChange={e => change({ belowAvgPct: e.target.value })} />
                </label>
                {!draft.ltv && <label className="option-row col-span-full">
                  <input type="checkbox" checked={draft.showUnfinanceable}
                    onChange={e => change({ showUnfinanceable: e.target.checked })} />
                  Show unfinanceable listings
                </label>}
              </div>
            </fieldset>
            <WebsiteFields {...fields} />
            <fieldset className="sheet-section">
              <legend>Exclusions</legend>
              <ExclusionFields {...fields} />
            </fieldset>
          </>}
          <fieldset className="sheet-section">
            <legend>Ranking</legend>
            <div className="purchase-filters">
              <SortField rental={!purchase} value={draft.sortBy} change={sortBy => change({ sortBy })} />
              {purchase && <label>Min score
                <input type="number" min="0" max="100" step="any" value={draft.minScore}
                  onChange={e => change({ minScore: e.target.value })} />
              </label>}
            </div>
          </fieldset>
        </div>
        <div className="sheet-footer">
          <button type="button" onClick={() => {
            reset.current = true;
            setDraft({ ...filtersFromParams(new URLSearchParams()), genossenschaft: draft.genossenschaft });
          }}>Reset</button>
          <button type="submit">Apply filters</button>
        </div>
      </form>
    </dialog>
  );
}
