'use client';

import { DistrictSelect } from './DistrictSelect';
import { LtvFilter, FeesFilter } from './LtvFilter';
import type { Requirements } from '@/lib/filters';
import { HomeRequirements } from './HomeRequirements';
import { useState, useEffect } from 'react';

export interface MapFilterState extends Requirements {
  district: string;
  minScore: number;
  maxPrice: string;
  ltv: string;
  fees: string;
  maxEquity: string;
  genossenschaft: boolean;
  commuteTo: string;
  maxCommute: number;
}

interface MapFilterPopoverProps {
  open: boolean;
  onClose: () => void;
  initial: MapFilterState;
  onApply: (next: MapFilterState) => void;
}

const COMMUTE_OPTIONS = [
  { name: '', lat: '', lon: '' },
  { name: 'Stephansplatz',  lat: '48.2085', lon: '16.3726' },
  { name: 'Hauptbahnhof',   lat: '48.1855', lon: '16.3765' },
  { name: 'Donau City',     lat: '48.2376', lon: '16.4125' },
];

export const COMMUTE_COORDS: Record<string, { lat: string; lon: string }> = Object.fromEntries(
  COMMUTE_OPTIONS.filter((o) => o.name).map((o) => [o.name, { lat: o.lat, lon: o.lon }])
);

export function MapFilterPopover({ open, onClose, initial, onApply }: MapFilterPopoverProps) {
  const [district, setDistrict] = useState(initial.district);
  const [minScore, setMinScore] = useState(initial.minScore);
  const [requirements, setRequirements] = useState(initial);
  const [maxPrice, setMaxPrice] = useState(initial.maxPrice);
  const [commuteTo, setCommuteTo] = useState(initial.commuteTo);
  const [maxCommute, setMaxCommute] = useState(initial.maxCommute || 45);

  useEffect(() => {
    if (open) {
      setDistrict(initial.district);
      setMinScore(initial.minScore);
      setMaxPrice(initial.maxPrice);
      setRequirements(initial);
      setCommuteTo(initial.commuteTo);
      setMaxCommute(initial.maxCommute || 45);
    }
  }, [open, initial]);

  if (!open) return null;

  return (
    <div
      data-testid="filter-popover"
      className="absolute top-[calc(100%-5px)] right-5 w-[310px] max-h-[calc(100dvh-160px)] overflow-y-auto bg-card border border-neutral-300 rounded-xl shadow-[0_12px_32px_rgba(22,36,58,0.14)] p-[18px] z-[1300]"
      onClick={(e) => e.stopPropagation()}
    >
      <label htmlFor="map-district" className="block text-sm font-medium text-neutral-700 mb-1.5">District</label>
      <DistrictSelect
        id="map-district"
        data-testid="filter-district"
        value={district}
        onChange={(e) => setDistrict(e.target.value)}
        className="w-full text-sm border border-neutral-300 rounded-lg px-2.5 py-1.5"
      />
      {!initial.genossenschaft && <>
        <label htmlFor="map-min-score" className="block text-sm font-medium text-neutral-700 mt-3.5 mb-1.5">Min score</label>
        <input
          id="map-min-score"
          data-testid="filter-min-score"
          type="number"
          min={0}
          max={100}
          value={minScore}
          onChange={(e) => setMinScore(Number(e.target.value))}
          className="w-full text-sm border border-neutral-300 rounded-lg px-2.5 py-1.5"
        />
      </>}
      <label htmlFor="map-max-price" className="block text-sm font-medium text-neutral-700 mt-3.5 mb-1.5">Max price (€)</label>
      <input
        id="map-max-price"
        data-testid="filter-max-price"
        type="number"
        min={0}
        placeholder="Any price"
        value={maxPrice}
        onChange={(e) => setMaxPrice(e.target.value)}
        className="w-full text-sm border border-neutral-300 rounded-lg px-2.5 py-1.5"
      />
      <div className="purchase-filters !grid-cols-1">
        {!initial.genossenschaft && <>
          <LtvFilter value={requirements.ltv} change={ltv => setRequirements(current => ({ ...current, ltv }))} />
          <label>{requirements.ltv ? 'Max cash (€)' : 'Max equity (€)'}
            <input type="number" min={0} step="any" placeholder="No limit" value={requirements.maxEquity}
              onChange={event => setRequirements({ ...requirements, maxEquity: event.target.value })} />
          </label>
          {requirements.ltv && <FeesFilter value={requirements.fees} change={fees => setRequirements(current => ({ ...current, fees }))} />}
        </>}
        <HomeRequirements value={requirements} change={patch => setRequirements(current => ({ ...current, ...patch }))} />
      </div>
      <label htmlFor="map-commute" className="block text-sm font-medium text-neutral-700 mt-3.5 mb-1.5">Commute to</label>
      <select
        id="map-commute"
        data-testid="filter-commute"
        value={commuteTo}
        onChange={(e) => setCommuteTo(e.target.value)}
        className="w-full text-sm border border-neutral-300 rounded-lg px-2.5 py-1.5"
      >
        {COMMUTE_OPTIONS.map((o) => (
          <option key={o.name} value={o.name}>
            {o.name || 'Any destination'}
          </option>
        ))}
      </select>
      {commuteTo && (
        <>
          <label htmlFor="map-max-commute" className="block text-sm font-medium text-neutral-700 mt-3.5 mb-1.5">Max walk (min)</label>
          <input
            id="map-max-commute"
            data-testid="filter-max-commute"
            type="number"
            min={5}
            max={120}
            step={5}
            value={maxCommute}
            aria-describedby="map-walk-help"
            onChange={(e) => setMaxCommute(Number(e.target.value))}
            className="w-full text-sm border border-neutral-300 rounded-lg px-2.5 py-1.5"
          />
          <p id="map-walk-help" className="text-xs text-neutral-600 mt-1">Walk times require a verified entrance.</p>
        </>
      )}
      <button
        data-testid="filter-apply"
        onClick={() => {
          onApply({ ...requirements, district, minScore, maxPrice, commuteTo, maxCommute });
          onClose();
        }}
        className="w-full mt-4 bg-[#d92b21] text-white text-sm font-semibold py-2 rounded-lg"
      >
        Apply
      </button>
    </div>
  );
}
