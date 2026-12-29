'use client';

interface LayerState {
  listings: boolean;
  stations: boolean;
  schools: boolean;
  heatmap: boolean;
}

interface MapLayersPopoverProps {
  open: boolean;
  verifiedCount: number;
  verifiedOnly: boolean;
  onVerifiedChange: (checked: boolean) => void;
  layers: LayerState;
  onToggle: (key: 'listings' | 'stations' | 'schools' | 'heatmap') => void;
  counts: { listings: number; stations: number; schools: number; heatmap: number };
}

const ROWS: Array<{ key: 'listings' | 'stations' | 'schools' | 'heatmap'; name: string; color: string; dotColor: string }> = [
  { key: 'listings', name: 'Listings', color: '#16243a', dotColor: 'bg-[var(--p-ink)]' },
  { key: 'stations', name: 'U-Bahn stations', color: '#3b6fd4', dotColor: 'bg-[#3b6fd4]' },
  { key: 'schools', name: 'Schools', color: '#2ba56b', dotColor: 'bg-[#2ba56b]' },
  { key: 'heatmap', name: 'District asking prices', color: '#d73027', dotColor: 'bg-[#d73027]' },
];

export function MapLayersPopover({ open, layers, onToggle, counts, verifiedCount, verifiedOnly, onVerifiedChange }: MapLayersPopoverProps) {
  if (!open) return null;
  return (
    <div
      data-testid="layers-popover"
      className="absolute top-[calc(100%-5px)] right-5 w-[224px] bg-card border border-neutral-300 rounded-xl shadow-[0_12px_32px_rgba(22,36,58,0.14)] p-2 z-[1100]"
      onClick={(e) => e.stopPropagation()}
    >
      {ROWS.map((row) => {
        const on = layers[row.key];
        return (
          <button
            type="button"
            aria-pressed={on}
            key={row.key}
            data-testid={`layer-row-${row.key}`}
            onClick={() => onToggle(row.key)}
            className={`flex items-center text-left w-full gap-2.5 px-2.5 py-3 rounded-lg cursor-pointer text-sm hover:bg-neutral-100 ${
              on ? 'bg-neutral-100' : ''
            }`}
          >
            <span className={`w-2 h-2 rounded-full flex-shrink-0 ${row.dotColor}`} />
            <span className="flex-1">{row.name}</span>
            <span className="text-sm text-neutral-600">{counts[row.key]}</span>
            <span
              data-testid={`layer-toggle-${row.key}`}
              className={`w-8 h-[18px] rounded-full relative transition-colors ${
                on ? 'bg-[var(--p-ink)]' : 'bg-neutral-300 dark:bg-neutral-500'
              }`}
            >
              <span
                className={`absolute top-0.5 w-3.5 h-3.5 rounded-full bg-white shadow-sm transition-all ${
                  on ? 'left-4' : 'left-0.5'
                }`}
              />
            </span>
          </button>
        );
      })}
      <label className="flex items-center gap-2 border-t border-neutral-200 mt-1 px-2 py-3 text-sm cursor-pointer">
        <input type="checkbox" checked={verifiedOnly} onChange={(e) => onVerifiedChange(e.target.checked)} />
        Verified entrances only ({verifiedCount})
      </label>
    </div>
  );
}
