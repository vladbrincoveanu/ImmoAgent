import styles from '@/app/_rentals/directory.module.css';
import { districts } from '@/lib/district-names';
import type { House } from '@/lib/vienna-houses';

const number = new Intl.NumberFormat('en-GB', { maximumFractionDigits: 1 });
const euro = new Intl.NumberFormat('en-GB', { style: 'currency', currency: 'EUR', maximumFractionDigits: 0 });
const districtName = (postcode: number) => districts[Math.floor(postcode / 10) % 100 - 1];

export function HouseRows({ houses }: { houses: House[] }) {
  return (
    <ul className={styles.results}>
      {houses.map(house => <li key={house.url}>
        <a href={house.url} target="_blank" rel="noopener noreferrer" data-provider>
          <div className={styles.facts}>
            <strong>{districtName(Number(house.postcode))} <span>· {house.postcode}</span></strong>
            <span lang="de">{house.title}</span>
          </div>
          <div><span>Price</span><strong>{euro.format(house.price_total)}</strong></div>
          <div><span className={styles.basis}>{house.rooms ? `${number.format(house.rooms)} ${house.rooms === 1 ? 'room' : 'rooms'}` : 'Living area'}</span>
            <strong>{number.format(house.area_m2)} m²</strong></div>
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor"
            strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M4 12h16m-7-7 7 7-7 7" />
          </svg>
        </a>
      </li>)}
    </ul>
  );
}
