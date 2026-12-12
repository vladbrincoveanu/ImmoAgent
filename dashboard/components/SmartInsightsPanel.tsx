'use client';

import React, { useEffect, useState } from 'react';
import { useSearchParams } from 'next/navigation';

interface Insights {
  total: number;
  visible: number;
  unfinanceable_count: number;
  avg_price: number | null;
  avg_price_per_m2: number | null;
  avg_score: number | null;
  district_count: number;
  below_avg_count: number;
  good_transit_count: number;
  best_deal_pct: number;
}

function formatK(value: number | null): string {
  if (value == null) return '—';
  if (value >= 1000) return `€${Math.round(value / 1000)}k`;
  return `€${value}`;
}

export function SmartInsightsPanel() {
  const searchParams = useSearchParams();
  const [data, setData] = useState<Insights | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    fetch(`/api/insights?${searchParams.toString()}`)
      .then((r) => r.ok ? r.json() : null)
      .then((d) => { if (!cancelled) setData(d); })
      .catch(() => { if (!cancelled) setData(null); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [searchParams]);

  if (!data || data.visible == null) return null;

  const cards: Array<{ label: string; value: string; sub?: string }> = [
    { label: 'Listings', value: `${data.visible}`, sub: data.unfinanceable_count > 0 ? `${data.unfinanceable_count} unfinanceable` : undefined },
    { label: 'Avg Price', value: formatK(data.avg_price) },
    { label: 'Avg €/m²', value: data.avg_price_per_m2 ? `€${data.avg_price_per_m2}` : '—' },
    { label: 'Avg Score', value: data.avg_score != null ? `${data.avg_score}` : '—' },
    { label: 'Districts', value: `${data.district_count}` },
    { label: 'Below zone avg', value: `${data.below_avg_count}`, sub: `${data.best_deal_pct}% of total` },
    { label: 'U-Bahn ≤5 min', value: `${data.good_transit_count}` },
  ];

  return (
    <div className="insights" data-testid="smart-insights" aria-busy={loading}>
      {cards.map(({ label, value, sub }) => (
        <div key={label}>
          <p>{label}</p>
          <strong>{value}</strong>
          {sub && <span>{sub}</span>}
        </div>
      ))}
    </div>
  );
}
