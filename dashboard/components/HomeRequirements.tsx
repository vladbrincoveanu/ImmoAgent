import type { Requirements } from '@/lib/filters';

export function HomeRequirements({ value, change }: {
  value: Requirements;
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
  </>;
}
