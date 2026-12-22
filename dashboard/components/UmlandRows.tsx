import styles from '@/app/_rentals/directory.module.css';
import type { UmlandHome } from '@/lib/umland';

const number = new Intl.NumberFormat('en-GB', { maximumFractionDigits: 1 });
const euro = new Intl.NumberFormat('en-GB', { style: 'currency', currency: 'EUR', maximumFractionDigits: 0 });

function distance({ exact, km }: UmlandHome) {
  if (!exact) return `About ${km} km`;
  return km < 1 ? `${Math.max(50, Math.round(km * 20) * 50)} m` : `${number.format(km)} km`;
}

export function UmlandRows({ homes }: { homes: UmlandHome[] }) {
  return (
    <ul className={styles.results}>
      {homes.map(home => <li key={home.url}>
        <a href={home.url} target="_blank" rel="noopener noreferrer" data-provider>
          <div className={styles.facts}>
            <strong>{home.town} <span>· {home.postcode}</span></strong>
            <span lang="de">{home.title}</span>
            <span>{home.kind === 'house' ? 'House' : 'Apartment'}
              {home.rooms ? ` · ${number.format(home.rooms)} ${home.rooms === 1 ? 'room' : 'rooms'}` : ''} · {number.format(home.area_m2)} m²</span>
            {home.prater.length > 0 && <span>Direct to Praterstern: {home.prater.join(', ')}</span>}
          </div>
          <div><span>Price</span><strong>{euro.format(home.price_total)}</strong></div>
          <div><span className={styles.basis}>{home.station}</span><strong>{distance(home)}</strong></div>
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor"
            strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M4 12h16m-7-7 7 7-7 7" />
          </svg>
        </a>
      </li>)}
    </ul>
  );
}
