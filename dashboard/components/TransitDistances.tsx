import type { Transit } from '@/lib/types';

const modes = ['bus', 'metro', 'tram'] as const;
type Mode = typeof modes[number];
const labels = { bus: 'Bus', metro: 'U-Bahn', tram: 'Tram' };
const basis = {
  exact: 'from entrance',
  publisher: 'from approximate pin',
  street: 'from street midpoint',
};

export function displayDistance(metres: number, approximate: boolean) {
  const step = approximate ? 50 : 10;
  if (metres < step) return '< ' + step + ' m';
  const rounded = Math.round(metres / step) * step;
  return rounded >= 1000 ? (rounded / 1000).toFixed(1) + ' km' : rounded + ' m';
}

function ModeIcon({ mode }: { mode: Mode }) {
  return (
    <svg aria-hidden="true" width="15" height="15" viewBox="0 0 20 20" fill="none"
      stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
      {mode === 'metro' ? (
        <path stroke="light-dark(#15559b, #96c5ff)" strokeWidth="3" d="M5 3v9a5 5 0 0 0 10 0V3" />
      ) : (
        <g stroke={mode === 'tram' ? 'light-dark(#be3028, var(--p-action))' : 'var(--p-positive)'}>
          <rect x="4" y={mode === 'bus' ? 2 : 5} width="12" height={mode === 'bus' ? 14 : 10} rx="2" />
          <path d="M4 10h12M7 13h.1M13 13h.1" />
          {mode === 'tram'
            ? <path d="M8 1h5l-3 4m-2 10-3 4m7-4 3 4M7 17h6" />
            : <path d="M6 16v2m8-2v2M4 5h12" />}
        </g>
      )}
    </svg>
  );
}

export function TransitDistances({ transit, children, variant = 'card' }: {
  transit?: Transit | null;
  children?: React.ReactNode;
  variant?: 'card' | 'compact' | 'detail' | 'listing';
}) {
  if (!transit) return (
    <span className="block text-xs text-neutral-600" data-testid="transit-unavailable">
      Transit distances unavailable · Location too imprecise
    </span>
  );

  const compact = variant === 'compact';
  const listing = variant === 'listing';
  const detail = listing || variant === 'detail';
  const estimated = transit.origin !== 'exact';
  return (
    <span className={'relative block text-neutral-900' + (listing ? ' listing-distances' : '')} data-testid="transit-distances">
      <span className="block text-xs text-neutral-600 mb-1">
        Straight line {basis[transit.origin]}
      </span>
      <span className={listing ? 'grid gap-3 mt-3' : detail ? 'grid gap-2' : 'grid grid-cols-3 gap-1'}>
        {children}
        {modes.map(mode => {
          const stop = transit[mode];
          const description = stop.name + ' · ' + stop.lines;
          return (
            <span key={mode} data-testid={'transit-' + mode} title={description}
              className={detail ? 'flex items-baseline gap-2 text-sm' : 'min-w-0'}>
              <span className={'flex items-center gap-1 text-xs text-neutral-600' + (detail ? ' w-[var(--distance-label-width,4rem)] shrink-0' : '')}>
                {!compact && <ModeIcon mode={mode} />}{labels[mode]}
              </span>
              {detail && <span className="min-w-0 break-words">{stop.name} <span className="text-neutral-600">{stop.lines}</span></span>}
              <span className={'block font-medium tabular-nums whitespace-nowrap ml-auto ' + (compact ? 'text-xs' : 'text-sm')}>
                {displayDistance(stop.distance_m, estimated)}
              </span>
              {!detail && <span className={compact ? 'sr-only' : 'block truncate text-xs text-neutral-600'}>{stop.name}</span>}
            </span>
          );
        })}
      </span>
      {variant === 'detail' && <TransitCredit />}
    </span>
  );
}

export function TransitCredit() {
  return <a className="inline-flex items-center mt-2 text-xs text-neutral-600 underline underline-offset-2"
    href="https://www.data.gv.at/katalog/dataset/cfba4373-a654-3e0b-80f8-348738169f95" target="_blank" rel="noopener noreferrer">
    Stop data · Wiener Linien · CC BY 4.0
  </a>;
}
