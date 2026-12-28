'use client';

import { useEffect, useState } from 'react';
import { eur } from '@/lib/financing';
import { dayOf, monthOffset } from '@/lib/market-history';
import styles from './ListingDetail.module.css';

interface MonthData {
  ym: string;
  median_per_m2: number;
  count: number;
}

interface DistrictTrendChartProps {
  bezirk: string;
}

/** The latest months in a row with enough homes. A thin or missing month ends the run: older months can't be compared across it. */
function recentRun(months: MonthData[]) {
  const enough = new Map(months.filter(month => month?.median_per_m2 > 0 && month.count >= 30).map(month => [month.ym, month]));
  const run: MonthData[] = [];
  let ym = dayOf(Date.now()).slice(0, 7);
  // The month in progress may simply have too few homes yet.
  if (!enough.has(ym)) ym = monthOffset(ym, -1);
  for (let month = enough.get(ym); month; month = enough.get(ym = monthOffset(ym, -1))) run.unshift(month);
  return run;
}

export function DistrictTrendChart({ bezirk }: DistrictTrendChartProps) {
  const [data, setData] = useState<MonthData[]>();

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    setData(undefined);
    fetch(`/api/district-trend/${encodeURIComponent(bezirk)}`, { signal })
      .then(response => response.ok ? response.json() : null)
      .then(result => {
        if (signal.aborted) return;
        setData(recentRun(Array.isArray(result?.months) ? result.months : []));
      })
      .catch(() => { if (!signal.aborted) setData([]); });
    return () => controller.abort();
  }, [bezirk]);

  if (!data) return <div className="text-xs text-muted">Loading trend…</div>;
  if (data.length < 2) return null;

  const highest = Math.max(...data.map((m) => m.median_per_m2));

  // Compute trend: compare first half vs second half
  const half = Math.floor(data.length / 2);
  const first = data.slice(0, half).reduce((s, m) => s + m.median_per_m2, 0) / half;
  const second = data.slice(half).reduce((s, m) => s + m.median_per_m2, 0) / (data.length - half);
  const trendPct = ((second - first) / first) * 100;

  return (
    <div data-testid="district-trend-chart">
      <h3>District price trend</h3>
      <p className={styles.note}>
        Median asking price per m² of homes for sale in {bezirk}, by the month we first saw them. Each month has at least 30 homes.
      </p>
      <div className={styles.chart} aria-hidden="true">
        {data.map(m => (
          <div key={m.ym} title={m.ym + ' · ' + eur(m.median_per_m2) + '/m² · ' + m.count + ' homes'}>
            <div style={{ height: m.median_per_m2 / highest * 100 + '%' }} data-testid={'bar-' + m.ym} />
          </div>
        ))}
      </div>
      <div className={styles.dates}><span>{data[0].ym}</span><span>{data[data.length - 1].ym}</span></div>
      <p className={styles.note} data-testid="district-trend-pct">
        {trendPct > 0 ? '+' : ''}{trendPct.toFixed(1)}% in the second half compared with the first.
      </p>
      <details className={styles.breakdown}>
        <summary>Monthly prices</summary>
        <table className={styles.table}>
          <thead><tr><th>Month</th><th>Homes</th><th>Median per m²</th></tr></thead>
          <tbody>{data.map(m => (
            <tr key={m.ym}><th scope="row">{m.ym}</th><td>{m.count}</td><td>{eur(m.median_per_m2)}</td></tr>
          ))}</tbody>
        </table>
      </details>
    </div>
  );
}
