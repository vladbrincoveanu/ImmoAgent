import type { PriceSource } from '@/lib/property-prices';
import { formatPrice, SOURCE_LABELS } from '@/lib/utils';
import { PriceChart, priceScale } from './PriceChart';
import styles from './PriceHistory.module.css';

const vienna = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Europe/Vienna', day: 'numeric', month: 'short', year: 'numeric',
});

export function PriceHistory({ sources }: { sources?: PriceSource[] }) {
  if (!sources?.length) return null;
  const changes = sources.reduce((sum, offer) => sum + offer.asks.length - 1, 0);
  const scale = priceScale(sources);
  return (
    <details className={styles.history} open={changes > 0 || sources.length > 1}>
      <summary>Price history
        <span>{sources.length > 1 ? sources.length + ' sites' :
          changes ? changes + (changes === 1 ? ' change' : ' changes') : 'No changes recorded'}</span>
      </summary>
      <p>These are the prices in the original ads. Investor and net prices can differ from the owner-occupier price.</p>
      {sources.map(offer => {
        const { source, url, archived, checked, asks } = offer;
        const name = SOURCE_LABELS[source] ?? source;
        return (
          <section aria-label={name + ' price history'} key={source}>
            <header>
              {url ? <a href={url} data-provider target="_blank" rel="noopener noreferrer">{name} ↗</a> : <strong>{name}</strong>}
              <span>{archived ? 'Off market' : checked ? 'Checked ' + vienna.format(checked) : ''}</span>
            </header>
            {scale && <PriceChart name={name} offer={offer} scale={scale} date={vienna} />}
            <ol>
              {asks.map(({ price, at }, i) => {
                const before = asks[i - 1]?.price;
                const change = before && price ? price - before : 0;
                return (
                  <li key={i}>
                    <span>{at ? vienna.format(at) : i ? 'Date unknown' : 'First observed'}</span>
                    {change !== 0 && <span className={change < 0 ? styles.cut : undefined}>
                      {change < 0 ? '−' : '+'}{formatPrice(Math.abs(change))}
                    </span>}
                    <strong>{formatPrice(price)}</strong>
                  </li>
                );
              }).reverse()}
            </ol>
          </section>
        );
      })}
    </details>
  );
}
