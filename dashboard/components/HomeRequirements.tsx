import { ENERGY_GRADES, upper } from '@/lib/energy-grade';
import { SOURCE_LABELS, selectedSources } from '@/lib/utils';
import type { Requirements } from '@/lib/filters';

// URLs store opt-ins. A checked “Hide” box means the opt-in is absent.
const exclusions = [
  { field: 'includeIndefinitelyRented', label: 'Hide rented homes', german: 'Vermietet' },
  { field: 'includeLeasehold', label: 'Hide homes on leased land', german: 'Baurecht, Pachtgrund' },
  { field: 'includePriceOnRequest', label: 'Hide homes without a listed price', german: 'Preis auf Anfrage' },
] as const;

export function HomeRequirements({ value, change }: {
  value: Requirements & { genossenschaft: boolean };
  change: (patch: Partial<Requirements>) => void;
}) {
  const selected = selectedSources(value.sources);
  return <>
    <label>Min rooms
      <input type="number" step="any" min="0" placeholder="Any" value={value.minRooms}
        onChange={event => change({ minRooms: event.target.value })} />
    </label>
    <label>Min area (m²)
      <input type="number" step="any" min="0" placeholder="Any" value={value.minArea}
        onChange={event => change({ minArea: event.target.value })} />
    </label>
    {!value.genossenschaft && <>
      <label>Max walk to U-Bahn
        <select value={value.maxUbahn} onChange={event => change({ maxUbahn: event.target.value })}>
          <option value="">Any walk</option>
          {[5, 10, 15].map(n => <option key={n} value={n}>{n} minutes</option>)}
        </select>
        <span className="text-xs font-normal text-neutral-600">Includes unknown walks</span>
      </label>
      <details className="text-xs self-end pb-2"><summary className="cursor-pointer underline">Planned stations</summary>
        <p className="mt-2">Planned for 2030 · U5 Frankhplatz and U2 Neubaugasse, Pilgramgasse, Reinprechtsdorfer Straße and Matzleinsdorfer Platz.
          Future connections don’t count toward walking times or scores.{' '}
          <a className="underline" href="https://www.wien.gv.at/verkehr/planung-u-bahn-u2u5">City of Vienna plans</a></p>
      </details>
      <label>Min floor
        <input type="number" min="0" max="99" placeholder="Any" value={value.minFloor}
          onChange={e => change({ minFloor: e.target.value })} />
      </label>
      <label>Condition
        <select value={value.condition} onChange={e => change({ condition: e.target.value })}>
          <option value="">Any condition</option>
          <option value="new">New or first use</option>
          <option value="good">Good or renovated</option>
          <option value="renovation">Needs work</option>
        </select>
      </label>
      <label className="flex items-center gap-2 min-h-11"><input type="checkbox" checked={value.lift}
        onChange={e => change({ lift: e.target.checked })} />Lift</label>
      <label className="flex items-center gap-2 min-h-11"><input type="checkbox" checked={value.balcony}
        onChange={e => change({ balcony: e.target.checked })} />Balcony or terrace</label>
      <label>Built from
        <input type="number" min="1" max="9999" placeholder="Any year" value={value.minYear}
          onChange={event => change({ minYear: event.target.value })} />
      </label>
      <label>Energy class (HWB)
        <select value={value.minEnergyClass} onChange={event => change({ minEnergyClass: event.target.value })}>
          <option value="">Any class</option>
          {ENERGY_GRADES.map(grade => (
            <option key={grade} value={grade}>{grade === 'G' ? 'Any stated HWB' : grade + ' · ≤ ' + upper[grade] + ' kWh/m²a'}</option>
          ))}
        </select>
      </label>
      <p className="text-xs text-neutral-600">HWB uses the 2025 thresholds plus the older A+ and A++ limits. Only numeric values qualify.</p>
      <label className="flex items-center gap-2 min-h-11 cursor-pointer">
        <input type="checkbox" className="shrink-0" checked={value.commissionFree}
          onChange={event => change({ commissionFree: event.target.checked })} />
        <span>Commission-free only <span className="block text-xs">(Provisionsfrei)</span></span>
      </label>
      <div role="group" aria-label="Listing websites" className="col-span-full">
        <div className="flex items-center justify-between gap-2 text-sm font-medium">
          <span>Listing websites</span>
          {selected.length ? <button type="button" className="underline underline-offset-4"
            onClick={() => change({ sources: '' })}>All websites</button>
            : <span className="text-muted font-normal">All websites</span>}
        </div>
        <div className="mt-1 grid grid-cols-[repeat(auto-fit,minmax(140px,1fr))] gap-x-3">
          {Object.entries(SOURCE_LABELS).map(([id, name]) => (
            <label key={id} className="flex items-center gap-2 min-h-11 cursor-pointer">
              <input type="checkbox" checked={selected.includes(id)}
                onChange={event => change({ sources: (event.target.checked
                  ? [...selected, id] : selected.filter(item => item !== id)).join(',') })} />
              {name}
            </label>
          ))}
        </div>
      </div>
      {exclusions.map(({ field, label, german }) => (
        <label key={field} className="flex items-center gap-2 min-h-11 cursor-pointer">
          <input type="checkbox" className="shrink-0" checked={!value[field]}
            onChange={event => change({ [field]: !event.target.checked })} />
          <span>{label} <span className="block text-xs">({german})</span></span>
        </label>
      ))}
    </>}
  </>;
}
