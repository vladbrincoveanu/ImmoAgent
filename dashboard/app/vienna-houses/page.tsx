import { cookies } from 'next/headers';
import { HomeTypeSwitch } from '@/components/HomeTypeSwitch';
import { ProResults } from '@/components/ProResults';
import { districts } from '@/lib/district-names';
import { membership } from '@/lib/mcp/alert-access';
import { getDb } from '@/lib/mongodb';
import { freeListings, pageInfo } from '@/lib/site';
import { filterHouses, houseFilters, loadHouses } from '@/lib/vienna-houses';
import styles from '../_rentals/directory.module.css';

export const dynamic = 'force-dynamic';

export const metadata = pageInfo('/vienna-houses', 'Vienna houses for sale',
  'Houses for sale in Vienna with price, living area, rooms and district. Search by district and budget.');

const number = new Intl.NumberFormat('en-GB', { maximumFractionDigits: 1 });
const euro = new Intl.NumberFormat('en-GB', { style: 'currency', currency: 'EUR', maximumFractionDigits: 0 });
const districtName = (postcode: number) => districts[Math.floor(postcode / 10) % 100 - 1];

export default async function Page({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const filters = houseFilters(await searchParams);
  const db = getDb();
  const [report, member] = await Promise.all([
    db && loadHouses(db).catch(error => {
      console.error('[vienna-houses]', error instanceof Error ? error.message : error);
      return null;
    }),
    db && cookies().then(jar => membership(db, jar)).catch(() => null),
  ]);
  const houses = report?.page ?? [];
  const found = filterHouses(houses, filters);
  const shown = member ? found : found.slice(0, freeListings);

  return <main className={`wrap ${styles.page}`} id="top" tabIndex={-1}>
    <h1>Vienna apartments and houses</h1>
    <HomeTypeSwitch current="/vienna-houses" />
    <p className={styles.lead}>
      {!report ? 'We couldn’t load the houses. Please try again later.'
        : !houses.length ? 'We have no current houses here right now. Please check again tomorrow.'
        : <>Houses for sale in Vienna. They have no score, because our score compares apartments and ignores land.</>}
      {' '}<a href="/around-vienna?type=house">See houses around Vienna near a train station</a>
    </p>
    {houses.length > 0 && <>
      <form className={`${styles.filters} ${styles.twoRows}`} role="search" aria-label="Filter Vienna houses">
        <label>District
          <select name="district" defaultValue={filters.district ?? ''}>
            <option value="">All districts</option>
            {districts.map((name, i) => <option key={name} value={1010 + i * 10}>{1010 + i * 10} {name}</option>)}
          </select>
        </label>
        <label>Max price (€)
          <input type="number" name="maxPrice" min="0" step="any" placeholder="Any price" defaultValue={filters.maxPrice ?? ''} />
        </label>
        <label>Min rooms
          <input type="number" name="minRooms" min="0" step="0.5" placeholder="Any" defaultValue={filters.minRooms ?? ''} />
        </label>
        <button type="submit">Show houses</button>
      </form>
      <div className={styles.count}>
        <div role="status"><strong>{found.length} {found.length === 1 ? 'house' : 'houses'}</strong></div>
        <span>Lowest price first</span>
      </div>
      {!found.length && <p>No house matches all your filters. Try changing one limit.</p>}
      <ul className={styles.results}>
        {shown.map(house => <li key={house.url}>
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
      {shown.length < found.length && <ProResults total={found.length} className="mt-8 rounded-lg border border-border p-5" />}
    </>}
    <section className={styles.guide}>
      <p>Ads from <a href="https://www.findmyhome.at/">FindMyHome</a>, <a href="https://www.wohnnet.at/">wohnnet</a> and{' '}
        <a href="https://immo.sn.at/">immo.SN</a>. Each link opens the original ad.</p>
    </section>
  </main>;
}
