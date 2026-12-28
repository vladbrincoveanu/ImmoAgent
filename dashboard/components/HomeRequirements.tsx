import { ENERGY_GRADES, upper } from '@/lib/energy-grade';
import { SOURCE_LABELS, selectedSources } from '@/lib/utils';
import type { Requirements } from '@/lib/filters';

type Fields = { value: Requirements; change: (patch: Partial<Requirements>) => void };

// URLs store opt-ins. A checked “Hide” box means the opt-in is absent.
const exclusions = [
  { field: 'includeIndefinitelyRented', label: 'Hide rented homes', german: 'Vermietet' },
  { field: 'includeLeasehold', label: 'Hide homes on leased land', german: 'Baurecht, Pachtgrund' },
  { field: 'includePriceOnRequest', label: 'Hide homes without a listed price', german: 'Preis auf Anfrage' },
] as const;

export function SizeFields({ value, change }: Fields) {
  return <>
    <label>Min rooms
      <input type="number" step="any" min="0" placeholder="Any" value={value.minRooms}
        onChange={event => change({ minRooms: event.target.value })} />
    </label>
    <label>Min area (m²)
      <input type="number" step="any" min="0" placeholder="Any" value={value.minArea}
        onChange={event => change({ minArea: event.target.value })} />
    </label>
  </>;
}

export function CommissionField({ value, change }: Fields) {
  return <label className="option-tile col-span-full">
    <input type="checkbox" checked={value.commissionFree}
      onChange={event => change({ commissionFree: event.target.checked })} />
    <span>Commission-free only <small>(Provisionsfrei)</small></span>
  </label>;
}

export function UbahnField({ value, change }: Fields) {
  return <div className="col-span-full">
    <div role="radiogroup" aria-labelledby="ubahn-label" aria-describedby="ubahn-note">
      <span id="ubahn-label" className="field-label">Max walk to U-Bahn</span>
      <div className="choice-tiles">
        {['', '5', '10', '15'].map(minutes => <label key={minutes} className="option-tile" data-any={!minutes}>
          <input type="radio" name="max-ubahn" className="sr-only" checked={value.maxUbahn === minutes}
            onChange={() => change({ maxUbahn: minutes })} />
          {minutes ? minutes + ' min' : 'Any'}
        </label>)}
      </div>
    </div>
    <p id="ubahn-note" className="field-note">Includes unknown walks</p>
    <details className="field-note">
      <summary>Planned stations</summary>
      <p>Planned for 2030 · U5 Frankhplatz and U2 Neubaugasse, Pilgramgasse, Reinprechtsdorfer Straße and Matzleinsdorfer Platz.
        Future connections don’t count toward walking times or scores.{' '}
        <a className="underline" href="https://www.wien.gv.at/verkehr/planung-u-bahn-u2u5">City of Vienna plans</a></p>
    </details>
  </div>;
}

export function BuildingFields({ value, change }: Fields) {
  return <>
    <label className="option-tile"><input type="checkbox" checked={value.lift}
      onChange={e => change({ lift: e.target.checked })} />Lift</label>
    <label className="option-tile"><input type="checkbox" checked={value.balcony}
      onChange={e => change({ balcony: e.target.checked })} />Balcony or terrace</label>
    <label>Min floor
      <input type="number" min="0" max="99" placeholder="Any" value={value.minFloor}
        onChange={e => change({ minFloor: e.target.value })} />
    </label>
    <label>Built from
      <input type="number" min="1" max="9999" placeholder="Any year" value={value.minYear}
        onChange={event => change({ minYear: event.target.value })} />
    </label>
    <label>Condition
      <select value={value.condition} onChange={e => change({ condition: e.target.value })}>
        <option value="">Any condition</option>
        <option value="new">New or first use</option>
        <option value="good">Good or renovated</option>
        <option value="renovation">Needs work</option>
      </select>
    </label>
    <label>Energy class (HWB)
      <select value={value.minEnergyClass} aria-describedby="hwb-note"
        onChange={event => change({ minEnergyClass: event.target.value })}>
        <option value="">Any class</option>
        {ENERGY_GRADES.map(grade => (
          <option key={grade} value={grade}>{grade === 'G' ? 'Any stated HWB' : grade + ' · ≤ ' + upper[grade] + ' kWh/m²a'}</option>
        ))}
      </select>
    </label>
    <p id="hwb-note" className="field-note col-span-full">HWB uses the 2025 thresholds plus the older A+ and A++ limits. Only numeric values qualify.</p>
  </>;
}

export function WebsiteFields({ value, change }: Fields) {
  const selected = selectedSources(value.sources);
  return <div role="group" aria-label="Listing websites" className="sheet-section">
    <div className="flex items-baseline justify-between gap-3">
      <h3>Listing websites</h3>
      {selected.length ? <button type="button" className="text-sm underline underline-offset-4"
        onClick={() => change({ sources: '' })}>All websites</button>
        : <span className="field-note">All websites</span>}
    </div>
    <div className="option-list">
      {Object.entries(SOURCE_LABELS).map(([id, name]) => (
        <label key={id} className="option-row">
          <input type="checkbox" checked={selected.includes(id)}
            onChange={event => change({ sources: (event.target.checked
              ? [...selected, id] : selected.filter(item => item !== id)).join(',') })} />
          {name}
        </label>
      ))}
    </div>
  </div>;
}

export function ExclusionFields({ value, change }: Fields) {
  return <>{exclusions.map(({ field, label, german }) => (
    <label key={field} className="option-row">
      <input type="checkbox" checked={!value[field]}
        onChange={event => change({ [field]: !event.target.checked })} />
      <span>{label} <small>({german})</small></span>
    </label>
  ))}</>;
}
