import { useState } from 'react';
import { districtLabel, districtName, useDistrictPaths } from '@/components/useDistrictPaths';
import type { MarketReport } from '@/lib/market-history';
import s from './market.module.css';

export { districtName };

const scale = ['#84221d', '#c7382b', '#e57d69', '#f4bca7', '#fbe2d6'];

function color(days: number) {
  return days < 7 ? 0 : days < 14 ? 1 : days < 30 ? 2 : days < 60 ? 3 : 4;
}

export function DistrictMap({ data, district = '', choose }: {
  data?: MarketReport['districts']; district?: string; choose?: (district: string) => void;
}) {
  const [hover, setHover] = useState('');
  const selected = hover || district;
  const row = data?.find(z => z.id === selected);
  const items = useDistrictPaths(selected);
  if (items && !items.length) return <p>Map unavailable. Choose a district from the list.</p>;
  return <div className={s.map}>
    {data && <div className={s.mapHead}>
      <h2>Median time online <span>· 12 full months</span></h2>
      <p>{row ? <>{districtName(selected)} · {row.timed
        ? `${row.days} days · ${row.timed} ${row.timed === 1 ? 'ad' : 'ads'}` : 'No timed ads'}</> : 'Select a district to compare it with Vienna.'}</p>
    </div>}
    {/* The labelled district select provides the same navigation by touch and keyboard. */}
    <svg viewBox="-8 -8 1016 794" aria-hidden="true" onMouseLeave={() => setHover('')}>
      {items?.map(({ id, d }) => {
        const zone = data?.find(z => z.id === id);
        const shade = zone && zone.timed >= 5 && zone.days != null ? color(zone.days) : null;
        const { number, x, y } = districtLabel(id);
        return <g key={id} onMouseEnter={() => setHover(id)} onClick={() => choose?.(district === id ? '' : id)}
          style={{ cursor: choose ? 'pointer' : 'default' }}>
          {!data && <title>{districtName(id)}</title>}
          <path d={d} fill={!data ? 'light-dark(#f6d5ca, #683932)' : shade == null ? 'light-dark(#e5e5e1, #484846)' : scale[shade]}
            stroke={selected === id ? 'var(--p-ink)' : 'var(--p-bg)'} strokeWidth={selected === id ? 6 : 3} strokeLinejoin="round" />
          <text x={x} y={y} dy=".34em" textAnchor="middle" fill={shade == null ? 'light-dark(#3a241e, var(--p-ink))' : shade < 2 ? 'white' : '#3a241e'}
            fontWeight={550} fontSize={number >= 10 ? 32 : 28}>{number}</text>
        </g>;
      })}
    </svg>
    {data && <div className={s.legend}>
      {['<7', '7–14', '14–30', '30–60', '60+'].map((label, i) =>
        <span key={label}><i style={{ background: scale[i] }} />{label}</span>)}
      <span>days</span><span className={s.few}><i />Under 5 ads</span>
    </div>}
  </div>;
}
