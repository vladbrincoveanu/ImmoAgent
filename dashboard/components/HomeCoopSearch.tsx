'use client';

import { RENT_BUCKETS } from '@/lib/coop-rent';
import { rememberFilters } from '@/lib/filter-memory';
import { DistrictSelect } from './DistrictSelect';

export function HomeCoopSearch({ german: de = false }: { german?: boolean }) {
  return (
    <form className="coop-search" role="search" aria-label={de ? 'Genossenschaftswohnungen' : 'Co-op rentals'} action="/coop"
      // A field left at "all" stays out of the address. An untouched form keeps the remembered search.
      onSubmit={event => {
        event.preventDefault();
        const chosen = new URLSearchParams();
        for (const [name, value] of new FormData(event.currentTarget)) if (value) chosen.set(name, String(value));
        if (chosen.size) rememberFilters('coop', chosen);
        location.assign('/coop' + (chosen.size ? '?' + chosen : ''));
      }}>
      <label>
        <span>{de ? 'Bezirk' : 'District'}</span>
        <DistrictSelect name="bezirk" defaultValue="" allLabel={de ? 'Alle Bezirke' : 'All districts'} />
      </label>
      <label>
        <span>{de ? 'Monatsmiete' : 'Monthly rent'}</span>
        <select name="rent" defaultValue="">
          <option value="">{de ? 'Alle Mieten' : 'Any rent'}</option>
          {RENT_BUCKETS.map(({ value, label }) => <option key={value} value={value}>{de ? label.replace('up to', 'bis').replace('1,000', '1.000') : label}</option>)}
        </select>
      </label>
      <button type="submit">{de ? 'Genossenschaften suchen' : 'Search co-ops'}</button>
    </form>
  );
}
