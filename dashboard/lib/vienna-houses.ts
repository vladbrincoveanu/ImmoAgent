import type { Db } from 'mongodb';
import { purchaseTabs } from './default-tab-cache';
import { freeListings } from './site';
import { freshSeconds } from './umland';
import { selectedSources } from './utils';

type StoredHouse = {
  _id: string; source: string; title: string; postcode: string; price_total: number; area_m2: number; rooms: number | null;
  image_url?: string | null;
};

/** Cheapest first. Agents advertise one house on several websites, so keep it once. */
export function rankHouses(rows: StoredHouse[]) {
  return [...new Map(rows.map(({ _id: url, source, title, postcode, price_total, area_m2, rooms, image_url = null }) => (
    [[postcode, price_total, Math.round(area_m2)].join('/'), { url, source, title, postcode, price_total, area_m2, rooms, image_url }]
  ))).values()].sort((a, b) => a.price_total - b.price_total);
}

export type House = ReturnType<typeof rankHouses>[number];

export function houseFilters(params: Record<string, string | string[] | undefined>) {
  const positive = (key: string) => {
    const value = Number(params[key]);
    return Number.isFinite(value) && value > 0 ? value : null;
  };
  return { district: positive('district'), maxPrice: positive('maxPrice'), minRooms: positive('minRooms'), minArea: positive('minArea'),
    sources: selectedSources(typeof params.sources === 'string' ? params.sources : null) };
}

export function filterHouses(houses: House[], { district, maxPrice, minRooms, minArea, sources }: ReturnType<typeof houseFilters>) {
  return houses.filter(house => (!district || Number(house.postcode) === district)
    && (!maxPrice || house.price_total <= maxPrice) && (!minRooms || (house.rooms ?? 0) >= minRooms)
    && (!minArea || house.area_m2 >= minArea) && (!sources.length || sources.includes(house.source)));
}

/** Houses arrive cheapest first, which every other order keeps. */
export function sortHouses(houses: House[], sort?: string) {
  return sort === 'price_desc' ? houses.toReversed()
    : sort === 'area_desc' ? houses.toSorted((a, b) => b.area_m2 - a.area_m2) : houses;
}

/** What a free search shows. */
export function firstHouses(found: House[]) {
  return { total: found.length, homes: found.slice(0, freeListings) };
}

export function loadHouses(db: Db) {
  return purchaseTabs.read('vienna-houses', async () => rankHouses(await db.collection<StoredHouse>('vienna_houses')
    .find({ processed_at: { $gte: Date.now() / 1000 - freshSeconds } }, { timeoutMS: 5000 }).toArray()));
}
