'use client';

import React from 'react';
import type { Requirements } from '@/lib/filters';
import { HomeRequirements } from './HomeRequirements';
import { CommuteFilter } from './CommuteFilter';
import { type SortOption } from '@/lib/filters';

const SORT_OPTIONS: ReadonlyArray<{ value: SortOption; label: string }> = [
  { value: 'score_desc', label: 'Highest score' },
  { value: 'price_asc', label: 'Lowest price' },
  { value: 'price_desc', label: 'Highest price' },
  { value: 'date_desc', label: 'Newest first' },
  { value: 'area_desc', label: 'Largest first' },
];

export type { SortOption };

interface FilterBarProps {
  requirements?: Requirements;
  onRequirementsChange?: (patch: Partial<Requirements>) => void;
  minScore: string;
  onMinScoreChange: (v: string) => void;
  district: string;
  onDistrictChange: (v: string) => void;
  onRefresh?: () => void;
  sortBy?: SortOption;
  onSortChange?: (sort: SortOption) => void;
  maxPrice?: string;
  onMaxPriceChange?: (v: string) => void;
  showUnfinanceable?: boolean;
  onShowUnfinanceableChange?: (v: boolean) => void;
  equity?: string;
  onEquityChange?: (v: string) => void;
  rate?: string;
  onRateChange?: (v: string) => void;
  maxEquity?: string;
  onMaxEquityChange?: (v: string) => void;
  belowAvgPct?: string;
  onBelowAvgPctChange?: (v: string) => void;
  destName?: string;
  maxCommute?: string;
  onDestChange?: (name: string, lat: string, lon: string) => void;
  onMaxCommuteChange?: (v: string) => void;
}

export function FilterBar({
  requirements, onRequirementsChange,
  minScore, onMinScoreChange,
  district, onDistrictChange,
  onRefresh, sortBy, onSortChange,
  maxPrice, onMaxPriceChange,
  showUnfinanceable, onShowUnfinanceableChange,
  equity, onEquityChange,
  rate, onRateChange,
  maxEquity, onMaxEquityChange,
  belowAvgPct, onBelowAvgPctChange,
  destName, maxCommute, onDestChange, onMaxCommuteChange,
}: FilterBarProps) {
  const requirementCount = requirements ? Object.values(requirements).filter(Boolean).length : 0;
  const effectiveSort = sortBy ?? 'score_desc';

  return (
    <div className="purchase-filters">
      <label>District
        <input type="text" inputMode="numeric" placeholder="e.g. 02" value={district}
          onChange={e => onDistrictChange(e.target.value)} />
      </label>
      {maxPrice != null && onMaxPriceChange && (
        <label>Max price (€)
          <input type="number" min="0" step="any" placeholder="Any price" value={maxPrice}
            onChange={e => onMaxPriceChange(e.target.value)} />
        </label>
      )}
      <label>Min score
        <input type="number" min="0" max="100" step="any" value={minScore}
          onChange={e => onMinScoreChange(e.target.value)} />
      </label>
      {maxEquity != null && onMaxEquityChange && (
        <label data-testid="max-equity-filter">Max equity (€)
          <input type="number" min="0" step="any" placeholder="e.g. 200000" value={maxEquity}
            onChange={e => onMaxEquityChange(e.target.value)} />
        </label>
      )}
      {onDestChange && (
        <CommuteFilter destName={destName} maxCommute={maxCommute}
          onDestChange={onDestChange} onMaxChange={onMaxCommuteChange} />
      )}
      <label>Sort by
        <select value={effectiveSort} onChange={e => onSortChange?.(e.target.value as SortOption)}>
          {SORT_OPTIONS.map(opt => <option key={opt.value} value={opt.value}>{opt.label}</option>)}
        </select>
      </label>
      <div className="filter-actions">
        {onRefresh && <button type="button" onClick={onRefresh}>Refresh</button>}
        {showUnfinanceable != null && onShowUnfinanceableChange && (
          <details>
            <summary>More filters{requirementCount > 0 && ` · ${requirementCount} active`}</summary>
            <div className="extra-filters">
              {requirements && onRequirementsChange && <HomeRequirements value={requirements} change={onRequirementsChange} />}
              {equity != null && onEquityChange && (
                <label>Equity (€)
                  <input type="number" min="0" step="any" value={equity}
                    onChange={e => onEquityChange(e.target.value)} />
                </label>
              )}
              {rate != null && onRateChange && (
                <label>Interest rate (%)
                  <input type="number" min="0" step="any" value={rate}
                    onChange={e => onRateChange(e.target.value)} />
                </label>
              )}
              {belowAvgPct != null && onBelowAvgPctChange && (
                <label data-testid="below-avg-filter">Below district average (%)
                  <input type="number" min="0" max="100" step="any" placeholder="e.g. 10" value={belowAvgPct}
                    onChange={e => onBelowAvgPctChange(e.target.value)} />
                </label>
              )}
              <label className="flex items-center gap-2">
                <input type="checkbox" checked={showUnfinanceable}
                  onChange={e => onShowUnfinanceableChange(e.target.checked)} />
                Show unfinanceable listings
              </label>
            </div>
          </details>
        )}
      </div>
    </div>
  );
}
