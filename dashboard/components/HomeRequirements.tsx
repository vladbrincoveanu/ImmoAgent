import { ENERGY_GRADES } from '@/lib/energy-grade';
import type { Requirements } from '@/lib/filters';

// URLs store opt-ins. A checked “Hide” box means the opt-in is absent.
const exclusions = [
  { field: 'includeIndefinitelyRented', label: 'Hide indefinitely rented homes', german: 'Unbefristet vermietet' },
  { field: 'includeLeasehold', label: 'Hide homes on leased land', german: 'Baurecht, Pachtgrund' },
] as const;

export function HomeRequirements({ value, change }: {
  value: Requirements & { genossenschaft: boolean };
  change: (patch: Partial<Requirements>) => void;
}) {
  return <>
    <label>Min rooms
      <input type="number" step="any" min="0" placeholder="Any" value={value.minRooms}
        onChange={event => change({ minRooms: event.target.value })} />
    </label>
    <label>Min area (m²)
      <input type="number" step="any" min="0" placeholder="Any" value={value.minArea}
        onChange={event => change({ minArea: event.target.value })} />
    </label>
    <label>Built from
      <input type="number" min="1" max="9999" placeholder="Any year" value={value.minYear}
        onChange={event => change({ minYear: event.target.value })} />
    </label>
    {!value.genossenschaft && <>
      <label>Energy class (HWB)
        <select value={value.minEnergyClass} onChange={event => change({ minEnergyClass: event.target.value })}>
          <option value="">Any class</option>
          {ENERGY_GRADES.map(grade => (
            <option key={grade} value={grade}>{grade === 'A++' ? 'A++ only' : grade + ' or better'}</option>
          ))}
        </select>
      </label>
      {exclusions.map(({ field, label, german }) => (
        <label key={field} className="flex items-center gap-2 min-h-11 cursor-pointer">
          <input type="checkbox" className="shrink-0" checked={!value[field]}
            onChange={event => change({ [field]: !event.target.checked })} />
          <span>{label} <span className="block text-xs">({german})</span></span>
        </label>
      ))}
      <label className="flex items-center gap-2 min-h-11 cursor-pointer">
        <input type="checkbox" className="shrink-0" checked={value.commissionFree}
          onChange={event => change({ commissionFree: event.target.checked })} />
        <span>Commission-free only <span className="block text-xs">(Provisionsfrei)</span></span>
      </label>
    </>}
  </>;
}
