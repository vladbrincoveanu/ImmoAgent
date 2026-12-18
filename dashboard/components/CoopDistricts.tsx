'use client';

import { useState } from 'react';
import { districtLabel, districtName, useDistrictPaths } from './useDistrictPaths';

export function CoopDistricts({ counts, district, highlighted, choose }: {
  counts: Record<string, number>;
  district: string;
  highlighted: string;
  choose: (district: string) => void;
}) {
  const [hover, setHover] = useState('');
  const selected = hover || highlighted || district;
  const paths = useDistrictPaths(selected);
  const entries = Object.entries(counts).sort((a, b) => b[1] - a[1]);
  const peak = entries[0]?.[1] || 1;
  const matches = counts[selected] || 0;

  return (
    <aside className="coop-atlas" id="coop-atlas" aria-label="District map">
      <div className="coop-atlas-heading">
        <h2>Vienna districts</h2>
        {district && <button type="button" onClick={() => choose('')}>All districts</button>}
      </div>
      <p>{selected
        ? <>{districtName(selected)}{matches > 0 && ' · ' + matches + (matches === 1 ? ' match' : ' matches')}</>
        : 'Select a district to filter the results.'}</p>
      {/* Every district can also be chosen with the search form's native select. */}
      {paths && !paths.length ? <p>Map unavailable. Choose a district from the search menu.</p> : (
        <svg className="coop-map" viewBox="-8 -8 1016 794" aria-hidden="true" onMouseLeave={() => setHover('')}>
          {paths?.map(({ id, d }) => {
            const { number, x, y } = districtLabel(id);
            const share = (counts[id] || 0) / peak;
            const active = selected === id;
            const fill = active ? 'var(--p-ink)' : share > .65 ? '#b12820' : share > .3 ? '#f38e78' : share > 0 ? '#facbbd' : 'light-dark(#e8e7e2, #484846)';
            return (
              <g key={id} onMouseEnter={() => setHover(id)} onClick={() => choose(id === district ? '' : id)}>
                <title>{districtName(id)}</title>
                <path d={d} fill={fill} stroke="var(--p-bg)" strokeWidth="4" strokeLinejoin="round" />
                <text x={x} y={y} dy=".34em" textAnchor="middle" fill={active ? 'var(--p-bg)' : share > .65 ? 'white' : share > 0 ? '#171716' : 'var(--p-ink)'}
                  fontWeight={550} fontSize={number >= 10 ? 36 : 30}>{number}</text>
              </g>
            );
          })}
        </svg>
      )}
      <div className="coop-legend">
        Fewer matches
        <span aria-hidden="true"><i /><i /><i /><i /></span>
        More
      </div>
      {entries.length > 0 && (
        <ul className="coop-district-list" aria-label="Districts in these results">
          {entries.map(([id, count]) => (
            <li key={id}>
              <button type="button" aria-pressed={district === id} data-highlight={selected === id}
                onMouseEnter={() => setHover(id)} onMouseLeave={() => setHover('')}
                onFocus={() => setHover(id)} onBlur={() => setHover('')}
                onClick={() => choose(id === district ? '' : id)}>
                <span>{id}</span> {districtName(id)} <strong>{count}</strong>
              </button>
            </li>
          ))}
        </ul>
      )}
    </aside>
  );
}
