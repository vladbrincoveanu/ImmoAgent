import { useEffect, useState } from 'react';
import { districts } from '@/lib/district-names';
import type { MarketReport } from '@/lib/market-history';
import s from './market.module.css';

export function districtName(id: string) {
  return districts[(Number(id) - 1010) / 10] ?? 'Vienna';
}

// Interior label positions on the city's simplified district boundaries. Geometric
// centroids fall outside several of the narrow inner districts.
const labels = [
  [470,432], [610,456], [538,490], [478,500], [436,522], [420,490], [412,458], [422,424],
  [446,384], [558,688], [674,612], [350,590], [130,548], [108,372], [370,480], [306,412],
  [256,340], [402,360], [394,246], [498,318], [578,170], [768,356], [310,682],
];
type Path = { id: string; d: string };
type Boundary = { properties: { bezirk: string }; geometry: { coordinates: [number, number][][] } };
const scale = ['#84221d', '#c7382b', '#e57d69', '#f4bca7', '#fbe2d6'];

function color(days: number) {
  return days < 7 ? 0 : days < 14 ? 1 : days < 30 ? 2 : days < 60 ? 3 : 4;
}

export function DistrictMap({ data, district = '', choose }: {
  data?: MarketReport['districts']; district?: string; choose?: (district: string) => void;
}) {
  const [paths, setPaths] = useState<Path[]>();
  const [hover, setHover] = useState('');
  useEffect(() => {
    const controller = new AbortController();
    fetch('/vienna-districts.geojson', { signal: controller.signal }).then(r => r.json()).then(geo => {
      setPaths(geo.features.map(({ properties, geometry }: Boundary) => ({
        id: properties.bezirk,
        d: 'M' + geometry.coordinates[0].map(([lon, lat]) =>
          Math.round((lon - 16.1818) * 2527) + ',' + Math.round((48.3227 - lat) * 3792)).join('L') + 'Z',
      })));
    }).catch(() => { if (!controller.signal.aborted) setPaths([]); });
    return () => controller.abort();
  }, []);

  const selected = hover || district;
  const row = data?.find(z => z.id === selected);
  const items = paths?.slice().sort((a, b) => Number(a.id === selected) - Number(b.id === selected));
  if (paths && !paths.length) return <p>Map unavailable. Choose a district from the list.</p>;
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
        const number = (Number(id) - 1000) / 10;
        const [x, y] = labels[number - 1];
        return <g key={id} onMouseEnter={() => setHover(id)} onClick={() => choose?.(district === id ? '' : id)}
          style={{ cursor: choose ? 'pointer' : 'default' }}>
          {!data && <title>{districtName(id)}</title>}
          <path d={d} fill={!data ? '#f6d5ca' : shade == null ? '#e5e5e1' : scale[shade]}
            stroke={selected === id ? 'var(--p-ink)' : 'white'} strokeWidth={selected === id ? 6 : 3} strokeLinejoin="round" />
          <text x={x} y={y} dy=".34em" textAnchor="middle" fill={shade != null && shade < 2 ? 'white' : '#3a241e'}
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
