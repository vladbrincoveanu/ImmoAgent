import type { ListingBase } from '@/lib/types';

function average(values: Array<number | null>, decimals = 0) {
  const valid = values.filter((value): value is number => value != null && Number.isFinite(value));
  if (!valid.length) return null;
  return Number((valid.reduce((sum, n) => sum + n, 0) / valid.length).toFixed(decimals));
}

function formatK(value: number | null): string {
  if (value == null) return '—';
  if (value >= 1000) return `€${Math.round(value / 1000)}k`;
  return `€${value}`;
}

// Calculate from the same rows as the grid, including local filters and failed photos.
export function SmartInsightsPanel({ listings }: { listings: ListingBase[] }) {
  if (!listings.length) return null;
  const price = average(listings.map(l => l.price_total));
  const perMeter = average(listings.map(l => l.price_total && l.area_m2 ? l.price_total / l.area_m2 : null));
  const score = average(listings.map(l => l.score), 1);
  const districts = new Set(listings.map(l => l.bezirk).filter(Boolean));
  const comparisons = listings.map(l => l.price_vs_avg_pct).filter(pct => pct != null);
  const belowMedian = comparisons.filter(pct => pct < 0).length;
  const reported = listings.filter(l => l.ubahn_walk_minutes != null).length;
  const nearTransit = listings.filter(l => l.ubahn_walk_minutes != null && l.ubahn_walk_minutes <= 5).length;
  const cards: Array<{ label: string; value: string; sub?: string }> = [
    { label: 'Listings', value: String(listings.length) },
    { label: 'Avg asking price', value: formatK(price) },
    { label: 'Avg asking €/m²', value: perMeter ? `€${perMeter}` : '—' },
    { label: 'Avg Score', value: String(score ?? '—') },
    { label: 'Districts', value: String(districts.size) },
    {
      label: 'Below district median asking price per m²',
      value: comparisons.length ? String(belowMedian) : '—',
      sub: comparisons.length === listings.length
        ? `${Math.round(100 * belowMedian / listings.length)}% of total`
        : `${comparisons.length} of ${listings.length} compared`,
    },
    { label: 'U-Bahn ≤5 min', value: reported ? String(nearTransit) : '—', sub: reported ? 'Of ' + reported + ' reported' : 'No walks reported' },
  ];

  return (
    <div className="insights" data-testid="smart-insights">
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
