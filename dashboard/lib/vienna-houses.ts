import { mergeTenure, moveInStatus, tenureFacts } from './purchase-tenure';
import type { Db } from 'mongodb';
import { BUYER_VERSION } from './dashboard-snapshot';
import { purchaseTabs } from './default-tab-cache';
import { earliest, shareSightings } from './purchase-homes';
import { freeListings } from './site';
import { freshSeconds } from './umland';
import { selectedSources } from './utils';

export type StoredHouse = {
  first_scraped_at?: number; purchase_description?: string; available_from?: string;
  _id: string; processed_at?: number; source: string; title: string; postcode: string; price_total: number; area_m2: number; rooms: number | null;
  image_url?: string | null;
};

type OptIns = { includeIndefinitelyRented?: boolean; includeLeasehold?: boolean };

export type House = Omit<StoredHouse, '_id' | 'processed_at' | 'purchase_description' | 'available_from'> & { url: string; image_url: string | null; status?: string };

const houseKey = (home: Pick<StoredHouse, 'postcode' | 'price_total' | 'area_m2'>) =>
  [home.postcode, home.price_total, Math.round(home.area_m2)].join('/');
// A house can return at a different price under the same headline. A short one such as "Einfamilienhaus" fits many houses.
const relistKey = ({ title, postcode, area_m2, rooms }: Pick<StoredHouse, 'title' | 'postcode' | 'area_m2' | 'rooms'>) =>
  title?.length >= 40 && rooms ? JSON.stringify([title.trim().toLowerCase(), postcode, Math.round(area_m2), rooms]) : null;

/** Cheapest first. Agents advertise one house on several websites, so keep it once. Withdrawn ads only date a house. */
export function rankHouses(rows: StoredHouse[], withdrawn: StoredHouse[] = [], options: OptIns = {}) {
  const copies = new Map<string, House[]>();
  const past = new Map<string, number>();
  for (const row of withdrawn) for (const key of [houseKey(row), relistKey(row)]) {
    const date = earliest(row.first_scraped_at, key && past.get(key));
    if (key && date) past.set(key, date);
  }
  // A blank copy on another website must not bring back a house that is let or on leased land.
  const disclosures = new Map<string, ReturnType<typeof tenureFacts>>();
  // Keep every headline until we have matched repriced ads across websites.
  for (const row of rows.toSorted((a, b) => a._id.localeCompare(b._id))) {
    const facts = tenureFacts(row);
    const { _id: url, source, title, postcode, area_m2, rooms, image_url = null } = row;
    const price_total = facts.owner_price ?? row.price_total;
    const key = houseKey({ postcode, price_total, area_m2 });
    const prior = disclosures.get(key);
    if (prior) mergeTenure(facts, prior);
    disclosures.set(key, facts);
    if (facts.is_auction || facts.investor_only || source === 'derstandard') continue;
    if (!copies.has(key)) copies.set(key, []);
    copies.get(key)!.push({ url, source, title, postcode, price_total, area_m2, rooms, image_url,
      first_scraped_at: earliest(row.first_scraped_at, past.get(key)) ?? undefined });
  }
  const matches = shareSightings(copies, past, relistKey, house => house.source, houseKey);
  for (const [key, group] of copies) {
    const facts = disclosures.get(key)!;
    for (const ad of matches.get(key)!) mergeTenure(facts, disclosures.get(houseKey(ad))!);
    if (facts.restricted_use || (facts.leasehold_disclosed && !options.includeLeasehold) ||
        (facts.possession.endsWith('tenancy') && !options.includeIndefinitelyRented)) copies.delete(key);
    else group.at(-1)!.status = moveInStatus(facts);
  }
  const houses = [...copies.values()].map(group => {
    const house = group.at(-1)!;
    house.first_scraped_at = earliest(...group.map(ad => ad.first_scraped_at)) ?? undefined;
    return house;
  });
  return houses.sort((a, b) => a.price_total - b.price_total || a.url.localeCompare(b.url));
}

export function houseFilters(params: Record<string, string | string[] | undefined>) {
  const positive = (key: string) => {
    const value = Number(params[key]);
    return Number.isFinite(value) && value > 0 ? value : null;
  };
  const codes = typeof params.district === 'string' ? params.district.split(',').map(Number).filter(n => n > 0) : [];
  return { district: codes.join(','), maxPrice: positive('maxPrice'), minRooms: positive('minRooms'), minArea: positive('minArea'),
    includeLeasehold: params.include_leasehold === 'true', includeIndefinitelyRented: params.include_indefinitely_rented === 'true',
    sources: selectedSources(typeof params.sources === 'string' ? params.sources : null) };
}

export function filterHouses(houses: House[], { district, maxPrice, minRooms, minArea, sources }: ReturnType<typeof houseFilters>) {
  return houses.filter(house => (!district || district.split(',').includes(String(house.postcode)))
    && (!maxPrice || house.price_total <= maxPrice) && (!minRooms || (house.rooms ?? 0) >= minRooms)
    && (!minArea || house.area_m2 >= minArea) && (!sources.length || sources.includes(house.source)));
}

/** Houses arrive cheapest first, which every other order keeps. */
export function sortHouses(houses: House[], sort?: string) {
  return sort === 'date_desc' ? houses.toSorted((a, b) => (b.first_scraped_at ?? 0) - (a.first_scraped_at ?? 0))
    : sort === 'price_desc' ? houses.toReversed()
    : sort === 'area_desc' ? houses.toSorted((a, b) => b.area_m2 - a.area_m2) : houses;
}

/** What a free search shows. */
export function firstHouses(found: House[]) {
  return { total: found.length, homes: found.slice(0, freeListings) };
}

export async function currentHouses(db: Db, now = Date.now(), options: OptIns = {}) {
  const houses = db.collection<StoredHouse>('vienna_houses');
  const fresh = { $gte: now / 1000 - freshSeconds };
  return rankHouses(...await Promise.all([
    houses.find({ processed_at: fresh }, { timeoutMS: 5000 }).toArray(),
    houses.find({ processed_at: { $not: fresh } }, { timeoutMS: 5000, projection: {
      title: 1, postcode: 1, price_total: 1, area_m2: 1, rooms: 1, first_scraped_at: 1 } }).toArray(),
  ]), options);
}

export function loadHouses(db: Db, options: OptIns = {}) {
  const key = BUYER_VERSION + '-vienna-houses' + (options.includeLeasehold ? '/land' : '') + (options.includeIndefinitelyRented ? '/let' : '');
  return purchaseTabs.read(key, () => currentHouses(db, Date.now(), options));
}
