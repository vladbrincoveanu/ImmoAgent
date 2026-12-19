import { useState } from 'react';
import { districtLabel, districtName, useDistrictPaths } from '@/components/useDistrictPaths';
import type { MarketReport } from '@/lib/market-history';
import s from './market.module.css';

export { districtName };

const scale = ['#fbe2d6', '#f4bca7', '#e57d69', '#c7382b', '#84221d'];
const euro = new Intl.NumberFormat('en-GB', { maximumFractionDigits: 0 });

// Five equal groups of districts, so the map keeps its contrast under any size filter.
function priceBands(data: MarketReport['districts']) {
  const medians = data.filter(z => z.live.n >= 5).map(z => z.live.median!).sort((a, b) => a - b);
  return medians.length < 5 ? [] : [1, 2, 3, 4].map(k => Math.round(medians[Math.floor(medians.length * k / 5)] / 100) * 100);
}

export function DistrictMap({ data, district = '', choose }: {
  data?: MarketReport['districts']; district?: string; choose?: (district: string) => void;
}) {
  const [hover, setHover] = useState('');
  const selected = hover || district;
  const row = data?.find(z => z.id === selected)?.live;
  const bands = data ? priceBands(data) : [];
  const items = useDistrictPaths(selected);
  if (items && !items.length) return <p>Map unavailable. Choose a district from the list.</p>;
  return <div className={s.map}>
    {data && <div className={s.mapHead}>
      <h2>Median asking price per m² <span>· active ads</span></h2>
      <p>{row ? <>{districtName(selected)} · {row.n >= 5 ? `€${euro.format(row.median!)} · ` : ''}
        {euro.format(row.n)} {row.n === 1 ? 'ad' : 'ads'}</> : 'Select a district to compare it with Vienna.'}</p>
    </div>}
    {/* The labelled district select provides the same navigation by touch and keyboard. */}
    <svg viewBox="-8 -8 1016 794" aria-hidden="true" onMouseLeave={() => setHover('')}>
      {items?.map(({ id, d }) => {
        const zone = data?.find(z => z.id === id)?.live;
        const shade = zone && zone.n >= 5 && bands.length ? bands.filter(limit => zone.median! >= limit).length : null;
        const { number, x, y } = districtLabel(id);
        return <g key={id} onMouseEnter={() => setHover(id)} onClick={() => choose?.(district === id ? '' : id)}
          style={{ cursor: choose ? 'pointer' : 'default' }}>
          {!data && <title>{districtName(id)}</title>}
          <path d={d} fill={!data ? 'light-dark(#f6d5ca, #683932)' : shade == null ? 'light-dark(#e5e5e1, #484846)' : scale[shade]}
            stroke={selected === id ? 'var(--p-ink)' : 'var(--p-bg)'} strokeWidth={selected === id ? 6 : 3} strokeLinejoin="round" />
          <text x={x} y={y} dy=".34em" textAnchor="middle" fill={shade == null ? 'light-dark(#3a241e, var(--p-ink))' : shade > 2 ? 'white' : '#3a241e'}
            fontWeight={550} fontSize={number >= 10 ? 32 : 28}>{number}</text>
        </g>;
      })}
    </svg>
    {data && <div className={s.legend}>
      {bands.length > 0 && scale.map((background, i) => <span key={background}><i style={{ background }} />
        {i === 0 ? 'Under €' + euro.format(bands[0]) : '€' + euro.format(bands[i - 1]) + (i === bands.length ? ' or more' : '')}</span>)}
      <span className={s.few}><i />Under 5 ads</span>
    </div>}
  </div>;
}
