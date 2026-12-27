'use client';

import { useEffect, useState } from 'react';
import { eur } from '@/lib/financing';
import styles from './ListingDetail.module.css';

interface MonthData {
  ym: string;
  avg_price: number;
  avg_price_per_m2: number;
  count: number;
}

interface DistrictTrendChartProps {
  bezirk: string;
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
        // Only positive asking prices can serve as a baseline for percentage changes.
        const months: MonthData[] = Array.isArray(result?.months) ? result.months : [];
        setData(months.filter(month => Number.isFinite(month?.avg_price) && month.avg_price > 0 && month.count >= 30));
      })
      .catch(() => { if (!signal.aborted) setData([]); });
    return () => controller.abort();
  }, [bezirk]);

  if (!data) return <div className="text-xs text-muted">Loading trend…</div>;
  if (data.length < 2) return null;

  const maxPrice = Math.max(...data.map((m) => m.avg_price));

  // Compute trend: compare first half vs second half
  const half = Math.floor(data.length / 2);
  const first = data.slice(0, half).reduce((s, m) => s + m.avg_price, 0) / half;
  const second = data.slice(half).reduce((s, m) => s + m.avg_price, 0) / (data.length - half);
  const trendPct = ((second - first) / first) * 100;

  return (
    <div data-testid="district-trend-chart">
      <h3>District price trend</h3>
      <p className={styles.note}>
        Average asking prices in {bezirk} for {data.length} months with at least 30 listings over the past year.
      </p>
      <div className={styles.chart} aria-hidden="true">
        {data.map(m => (
          <div key={m.ym} title={m.ym + ' · ' + eur(m.avg_price) + ' · ' + m.count + ' listings'}>
            <div style={{ height: m.avg_price / maxPrice * 100 + '%' }} data-testid={'bar-' + m.ym} />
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
          <thead><tr><th>Month</th><th>Listings</th><th>Average price</th></tr></thead>
          <tbody>{data.map(m => (
            <tr key={m.ym}><th scope="row">{m.ym}</th><td>{m.count}</td><td>{eur(m.avg_price)}</td></tr>
          ))}</tbody>
        </table>
      </details>
    </div>
  );
}
