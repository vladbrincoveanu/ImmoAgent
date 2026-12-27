import { useEffect, useMemo, useState } from 'react';
import { usePro } from '@/components/AccountStatus';
import type { FilterState } from './filters';
import { houseQuery } from './house-query';
import type { House } from './vienna-houses';

export type FoundHouses = { total: number; homes: House[] };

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
