'use client';

import React, { useEffect, useState } from 'react';
import { useFilters } from '@/lib/useFilters';

interface Destination {
  name: string;
  lat: number;
  lon: number;
  category: string;
}

interface CommuteFilterProps {
  destName?: string;
  maxCommute?: string;
  onDestChange?: (name: string, lat: string, lon: string) => void;
  onMaxChange?: (v: string) => void;
}

export function CommuteFilter({
  destName = '',
  maxCommute = '',
  onDestChange,
  onMaxChange,
}: CommuteFilterProps = {}) {
  const [destinations, setDestinations] = useState<Destination[]>([]);

  useEffect(() => {
    fetch('/api/destinations')
      .then((r) => r.json())
      .then((d) => setDestinations(d.destinations ?? []))
      .catch(() => {});
  }, []);

  const handleDestChange = (name: string) => {
    if (!onDestChange) return;
    if (!name) {
      onDestChange('', '', '');
      return;
    }
    const dest = destinations.find((d) => d.name === name);
    onDestChange(name, dest ? String(dest.lat) : '', dest ? String(dest.lon) : '');
  };

  return (
    <div className="commute-controls" data-testid="commute-filter">
      <label>Commute to
        <select value={destName} onChange={e => handleDestChange(e.target.value)} data-testid="commute-destination">
          <option value="">Any destination</option>
          {destinations.map(d => <option key={d.name} value={d.name}>{d.name}</option>)}
        </select>
      </label>
      {destName && (
        <label>Max walk (min)
          <input type="number" min="5" max="120" step="any" placeholder="45"
            value={maxCommute} onChange={e => onMaxChange?.(e.target.value)}
            data-testid="commute-max" title="Estimated walking time in minutes" />
          <span className="text-xs text-neutral-600">Walk times require a verified entrance.</span>
        </label>
      )}
    </div>
  );
}

export function WalkLimitNotice({ minutes, includeUnknown, verifiedOnly = false }: {
  minutes: number;
  includeUnknown: boolean;
  verifiedOnly?: boolean;
}) {
  const { update } = useFilters();
  return (
    <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 px-4 py-2 bg-neutral-50 text-sm text-neutral-700">
      <span role="status">{includeUnknown && !verifiedOnly
        ? `The ${minutes}-minute limit applies only to homes with verified entrances.`
        : `Only verified entrances within an estimated ${minutes}-minute walk count as matches.`}</span>
      {!verifiedOnly && <label className="inline-flex items-center gap-2">
        <input type="checkbox" checked={includeUnknown}
          onChange={event => update({ includeUnknownWalk: event.target.checked })} />
        Include homes with unknown walk times
      </label>}
      <button type="button" className="underline underline-offset-2"
        onClick={() => update({ maxCommute: '', destName: '', destLat: '', destLon: '', includeUnknownWalk: false })}>
        Clear commute filter
      </button>
    </div>
  );
}
