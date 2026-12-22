import { cookies } from 'next/headers';
import { ProResults } from '@/components/ProResults';
import { membership } from '@/lib/mcp/alert-access';
import { getDb } from '@/lib/mongodb';
import { freeListings, pageInfo } from '@/lib/site';
import { filterUmland, loadUmland, praterLines, stationLimits, umlandFilters, type UmlandHome } from '@/lib/umland';
import styles from '../_rentals/directory.module.css';

export const dynamic = 'force-dynamic';

const title = 'Houses and apartments around Vienna near a train station';
export const metadata = pageInfo('/around-vienna', title,
  'Homes for sale within 40 km of central Vienna, with the closest train station and how far away it is.');

const number = new Intl.NumberFormat('en-GB', { maximumFractionDigits: 1 });
const euro = new Intl.NumberFormat('en-GB', { style: 'currency', currency: 'EUR', maximumFractionDigits: 0 });

function distance({ exact, km }: UmlandHome) {
  if (!exact) return `About ${km} km`;
  return km < 1 ? `${Math.max(50, Math.round(km * 20) * 50)} m` : `${number.format(km)} km`;
}

export default async function Page({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const filters = umlandFilters(await searchParams);
  const db = getDb();
  const [report, member] = await Promise.all([
    db && loadUmland(db).catch(error => {
      console.error('[around-vienna]', error instanceof Error ? error.message : error);
      return null;
    }),
    db && cookies().then(jar => membership(db, jar)).catch(() => null),
  ]);
  const homes = report?.page ?? [];
  const found = filterUmland(homes, filters);
  const shown = member ? found : found.slice(0, freeListings);

  return <main className={`wrap ${styles.page}`} id="top" tabIndex={-1}>
    <div className={styles.top}>
      <nav aria-label="Breadcrumbs">
        <a href="/dashboard">Vienna apartments and houses</a>
        <span aria-current="page">Around Vienna</span>
      </nav>
    </div>
    <h1>{title}</h1>
    <p className={styles.lead}>
      {!report ? 'We couldn’t load the homes. Please try again later.'
        : !homes.length ? 'We have no current homes here right now. Please check again tomorrow.'
        : <>Homes for sale in Lower Austria within 40 km of Stephansplatz. Each one shows its closest train station.</>}
    </p>
    {homes.length > 0 && <>
      <form className={`${styles.filters} ${styles.twoRows}`} role="search" aria-label="Filter homes around Vienna">
        <label>Type
          <select name="type" defaultValue={filters.type ?? ''}>
            <option value="">Houses and apartments</option>
            <option value="house">Houses</option>
            <option value="apartment">Apartments</option>
          </select>
        </label>
        <label>Max price (€)
          <input type="number" name="maxPrice" min="0" step="any" placeholder="Any price" defaultValue={filters.maxPrice ?? ''} />
        </label>
        <label>Min rooms
          <input type="number" name="minRooms" min="0" step="0.5" placeholder="Any" defaultValue={filters.minRooms ?? ''} />
        </label>
        <label>Train station within
          <select name="station" defaultValue={filters.station ?? ''}>
            <option value="">Any distance</option>
            {stationLimits.map(km => <option key={km} value={km}>{km} km</option>)}
          </select>
        </label>
        <label>Train to Praterstern
          <select name="prater" defaultValue={filters.prater ? 'direct' : ''}>
            <option value="">Any station</option>
            <option value="direct">Direct train</option>
          </select>
        </label>
        <button type="submit">Show homes</button>
      </form>
      <div className={styles.count}>
        <div role="status"><strong>{found.length} {found.length === 1 ? 'home' : 'homes'}</strong></div>
        <span>Closest to a station first, one home per location at a time</span>
      </div>
      {!found.length && <p>No home matches all your filters. Try changing one limit.</p>}
      <ul className={styles.results}>
        {shown.map(home => <li key={home.url}>
          <a href={home.url} target="_blank" rel="noopener noreferrer" data-provider>
            <div className={styles.facts}>
              <strong>{home.town} <span>· {home.postcode}</span></strong>
              <span lang="de">{home.title}</span>
              <span>{home.kind === 'house' ? 'House' : 'Apartment'}
                {home.rooms ? ` · ${number.format(home.rooms)} ${home.rooms === 1 ? 'room' : 'rooms'}` : ''} · {number.format(home.area_m2)} m²</span>
              {praterLines(home.station).length > 0 && <span>Direct to Praterstern: {praterLines(home.station).join(', ')}</span>}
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
      {shown.length < found.length && <ProResults total={found.length} className="mt-8 rounded-lg border border-border p-5" />}
    </>}
    <section className={styles.guide}>
      <h2>How we measure the distance</h2>
      <p>Distances are straight lines, so the walk is longer. “About” means the ad names only the town. Ask the seller for the
        address before you rely on it. We don’t check how often trains run.</p>
      <p>“Direct to Praterstern” means a train from the closest station reaches Praterstern, next to the Prater, without a change. The line
        between Praterstern and Hauptbahnhof is <a href="https://www.oebb.at/de/fahrplan/baustelleninformation/bauarbeiten-stammstrecke">closed
        until the end of October 2027</a>, so for now only lines from the north count. Trains from the south, such as Mödling or Baden, and S7
        from Schwechat stop before Praterstern, and REX1 is diverted around it.</p>
      <p>Ads from <a href="https://immo.sn.at/">immo.SN</a>. Each link opens the original ad. Stations ©{' '}
        <a href="https://www.openstreetmap.org/copyright">OpenStreetMap contributors</a>.</p>
    </section>
  </main>;
}
