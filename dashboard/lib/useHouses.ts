import { useEffect, useMemo, useState } from 'react';
import { usePro } from '@/components/AccountStatus';
import { priceForCash, financingParams } from './financing';
import { paramsFromFilters, type FilterState } from './filters';
import { validateDistrict } from './validators';
import type { House } from './vienna-houses';

export type FoundHouses = { total: number; homes: House[] };

/** The search for houses, or null when a filter needs facts that house ads don't give us. */
function houseQuery(filters: FilterState) {
  const { homeType, minScore, minYear, commissionFree, minEnergyClass, belowAvgPct, maxCommute, destLat, destLon,
    includeUnknownWalk, district, maxPrice, maxEquity, minRooms, minArea, sources, sortBy } = filters;
  if (homeType === 'apartment' || Number(minScore) || minYear || commissionFree || minEnergyClass || belowAvgPct
    || (maxCommute && destLat && destLon && !includeUnknownWalk)) return null;
  // Without a chosen loan share, estimate the cash as for a home without a bank estimate.
  const { ltv = 80, fees } = financingParams(paramsFromFilters(filters));
  const affordable = maxEquity ? Math.max(1, priceForCash(Number(maxEquity), ltv, fees) ?? Infinity) : Infinity;
  const price = Math.min(Number(maxPrice) || Infinity, affordable);
  return new URLSearchParams(Object.entries({
    // Saved searches can use 2 or 02 instead of 1020.
    district: validateDistrict(district) ?? '', maxPrice: price < Infinity ? String(price) : '', minRooms, minArea, sources,
    sort: sortBy === 'price_desc' || sortBy === 'area_desc' ? sortBy : '',
  }).filter(([, value]) => value)).toString();
}

/** Vienna houses for the dashboard's search. `initial` answers the search without filters. */
export function useHouses(filters: FilterState, initial: FoundHouses | null) {
  const pro = usePro();
  const query = houseQuery(filters);
  const [result, setResult] = useState<{ query: string; all: boolean; found?: FoundHouses } | null>(
    initial && { query: '', all: false, found: initial });
  const current = result?.query === query ? result : null;
  const ready = !!current && (current.all || !pro);

  useEffect(() => {
    if (query === null || ready) return;
    const controller = new AbortController();
    // Group price digits into one request, as the apartment search does.
    const timer = setTimeout(async () => {
      try {
        const response = await fetch(`/api/vienna-houses?${query}${pro ? '&all=1' : ''}`, { signal: controller.signal });
        if (!response.ok) throw new Error(String(response.status));
        const found = await response.json();
        setResult({ query, all: pro, found });
      } catch {
        if (!controller.signal.aborted) setResult({ query, all: pro });
      }
    }, result ? 300 : 0);
    return () => { clearTimeout(timer); controller.abort(); };
    // `result` only sets the delay. Its own change must not start another request.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [query, pro, ready]);

  const homes = useMemo(() => current?.found?.homes ?? [], [current]);
  return { homes, total: current?.found?.total ?? 0, unknown: query === null,
    pending: query !== null && !current, failed: !!current && !current.found };
}
