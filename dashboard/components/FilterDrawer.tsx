'use client';

import { useEffect, useRef, useState } from 'react';
import { filtersFromParams, type FilterState } from '@/lib/filters';
import { useFilters } from '@/lib/useFilters';
import { ProfileSelector } from './ProfileSelector';
import { FilterBar } from './FilterBar';

export function FilterDrawer({ onClose }: { onClose: () => void }) {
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
      className="m-0 mt-auto w-full max-w-none rounded-t-2xl backdrop:bg-black/40">
      <form className="p-5" onSubmit={event => {
        event.preventDefault();
        update(draft);
        onClose();
      }}>
        <div className="flex items-center justify-between mb-4">
          <h2 id="filter-title" className="text-xl font-medium">Filters</h2>
          <button type="button" onClick={onClose}>Close</button>
        </div>
        <ProfileSelector value={draft.profile} onChange={profile => change({ profile })} />
        <FilterBar {...draft} ltv={draft.genossenschaft ? undefined : draft.ltv} requirements={{ minArea: draft.minArea, minRooms: draft.minRooms, minYear: draft.minYear }}
          onRequirementsChange={change} onMinScoreChange={minScore => change({ minScore })}
          onDistrictChange={district => change({ district })} onSortChange={sortBy => change({ sortBy })}
          onMaxPriceChange={maxPrice => change({ maxPrice })}
          onShowUnfinanceableChange={showUnfinanceable => change({ showUnfinanceable })}
          onLtvChange={draft.genossenschaft ? undefined : ltv => change({ ltv })} onFeesChange={draft.genossenschaft ? undefined : fees => change({ fees })} onRateChange={rate => change({ rate })}
          onMaxEquityChange={maxEquity => change({ maxEquity })}
          onBelowAvgPctChange={belowAvgPct => change({ belowAvgPct })}
          onDestChange={(destName, destLat, destLon) => change({ destName, destLat, destLon })}
          onMaxCommuteChange={maxCommute => change({ maxCommute })} />
        <div className="flex gap-3">
          <button type="button" onClick={() => setDraft(filtersFromParams(new URLSearchParams()))}
            className="flex-1 h-12 border rounded-lg">Reset</button>
          <button className="flex-1 h-12 rounded-lg bg-neutral-900 text-white">Apply filters</button>
        </div>
      </form>
    </dialog>
  );
}
