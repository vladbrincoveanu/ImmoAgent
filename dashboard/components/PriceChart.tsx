import type { PriceSource } from '@/lib/property-prices';
import { formatPrice } from '@/lib/utils';
import styles from './PriceHistory.module.css';

const DAY = 86400000;
const PLOT = 100;
const compact = new Intl.NumberFormat('en-GB', {
  style: 'currency', currency: 'EUR', notation: 'compact', minimumFractionDigits: 0, maximumFractionDigits: 2,
});

// Some price must be known, and only the first ask may lack a date. A later undated change has no place on a time axis.
const drawable = ({ asks, checked }: PriceSource) => checked != null
  && asks.some(({ price }) => price != null)
  && asks.every(({ at }, i) => !i || (at != null && at >= (asks[i - 1].at ?? 0)));

/** One scale for every site, so the same height always means the same price. */
export function priceScale(sources: PriceSource[]) {
  const offers = sources.filter(drawable);
  const dates = offers.flatMap(o => [...o.asks.map(a => a.at), o.checked]).filter(at => at != null);
  const prices = offers.flatMap(o => o.asks.map(a => a.price)).filter(price => price != null);
  const first = Math.min(...dates), to = Math.max(...dates);
  if (!prices.length || to - first < DAY) return null;
  const undated = offers.some(o => o.asks[0].at == null);
  const low = Math.min(...prices), high = Math.max(...prices);
  // At least 12% of the price, so a small change does not look like a crash.
  const half = Math.max((high - low) * .6, high * .06);
  const middle = (high + low) / 2, raw = half * 2 / 3;
  const power = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 5, 10].map(n => n * power).find(n => n >= raw)!;
  const ticks = [Math.floor((middle - half) / step) * step];
  while (ticks[ticks.length - 1] < middle + half) ticks.push(ticks[ticks.length - 1] + step);
  return { from: undated ? first - (to - first) * .15 : first, to, undated, ticks };
}

export function PriceChart({ name, offer, scale, date }: {
  name: string; offer: PriceSource; scale: NonNullable<ReturnType<typeof priceScale>>; date: Intl.DateTimeFormat;
}) {
  if (!drawable(offer)) return null;
  const { from, to, undated, ticks } = scale;
  const bottom = ticks[0], top = ticks[ticks.length - 1];
  const x = (at: number | null) => ((at ?? from) - from) / (to - from) * 100;
  const y = (price: number) => 8 + (top - price) / (top - bottom) * PLOT;

  return (
    <svg className={styles.chart} role="img" aria-label={name + ' asking price over time'}>
      {ticks.map(tick => <g key={tick}>
        <line className={styles.grid} x1="0" x2="100%" y1={y(tick)} y2={y(tick)} />
        <text x="-8" y={y(tick)} dy=".35em" textAnchor="end">{compact.format(tick)}</text>
      </g>)}
      {offer.asks.map(({ price, at }, i) => {
        const end = offer.asks[i + 1]?.at ?? offer.checked;
        const before = offer.asks[i - 1]?.price;
        return <g key={i}>
          <title>{formatPrice(price) + '\n' + (at ? date.format(at) + ' – ' : 'Until ') + date.format(end!)}</title>
          <rect x={x(at) + '%'} width={x(end) - x(at) + '%'} y="0" height={PLOT + 16} fill="transparent" />
          {price != null && <line className={styles.line} x1={x(at) + '%'} x2={x(end) + '%'} y1={y(price)} y2={y(price)} />}
          {price != null && before != null &&
            <line className={styles.line} x1={x(at) + '%'} x2={x(at) + '%'} y1={y(before)} y2={y(price)} />}
          {price != null && i === offer.asks.length - 1 && <circle cx={x(end) + '%'} cy={y(price)} r="4" />}
        </g>;
      })}
      <text x="0" y={PLOT + 32}>{undated ? 'Earlier' : date.format(from)}</text>
      <text x="100%" y={PLOT + 32} textAnchor="end">{date.format(to)}</text>
    </svg>
  );
}
