'use client';

interface TimeOnMarketBadgeProps {
  /** Never the last refresh, which would make an old home look new. */
  firstSeen: number | string | null | undefined;
}

export function TimeOnMarketBadge({ firstSeen }: TimeOnMarketBadgeProps) {
  if (!firstSeen) return null;
  const ms = typeof firstSeen === 'string' ? Date.parse(firstSeen) : firstSeen > 1e12 ? firstSeen : firstSeen * 1000;
  if (!Number.isFinite(ms)) return null;
  const ageMs = Date.now() - ms;
  const days = Math.floor(ageMs / (1000 * 60 * 60 * 24));

  if (days < 0) return null;
  const label = 'Seen here since ' + new Intl.DateTimeFormat('en-GB', {
    day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Europe/Vienna',
  }).format(ms);
  const cls = days < 1 ? 'bg-emerald-100 text-emerald-800' : 'bg-neutral-100 text-neutral-700';
  return (
    <span
      className={`inline-flex items-center gap-0.5 text-xs font-medium rounded px-1.5 py-0.5 ${cls}`}
      data-testid="time-on-market-badge"
      data-days={days}
    >
      <span className="w-1.5 h-1.5 rounded-full bg-current opacity-60" /> {label}
    </span>
  );
}

interface PriceDropBadgeProps {
  priceHistory: Array<{ price_total?: number | null; date?: number }> | null | undefined;
  currentPrice: number | null | undefined;
}

export function PriceDropBadge({ priceHistory, currentPrice }: PriceDropBadgeProps) {
  if (!priceHistory || priceHistory.length < 1 || currentPrice == null) return null;
  const first = priceHistory[0];
  if (first.price_total == null) return null;
  if (first.price_total <= currentPrice) return null; // no drop
  const drop = first.price_total - currentPrice;
  const pct = Math.round((drop / first.price_total) * 100);
  if (pct < 1) return null;
  return (
    <span
      className="inline-flex items-center gap-0.5 text-xs font-semibold rounded px-1.5 py-0.5 bg-red-100 text-red-800"
      data-testid="price-drop-badge"
      data-drop-pct={pct}
      title={`Originally ${first.price_total.toLocaleString('de-AT')} €, now ${currentPrice.toLocaleString('de-AT')} €`}
    >
      <svg className="w-2.5 h-2.5" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={3} d="M19 14l-7 7m0 0l-7-7m7 7V3"/></svg>
      -{pct}%
    </span>
  );
}
