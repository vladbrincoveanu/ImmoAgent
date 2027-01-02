import type { Db } from 'mongodb';
import stations from '@/data/umland-stations.json';
import { purchaseTabs } from './default-tab-cache';

type StoredHome = {
  _id: string; kind: 'house' | 'apartment'; title: string; postcode: string; town: string;
  price_total: number; area_m2: number; rooms: number | null; station: string; station_m: number;
  exact_pin: boolean; processed_at: number; image_url?: string | null; price_history?: object[];
};
export const stationLimits = [1, 2, 5];
// The scan reads every ad again twice a day. An ad it has missed for three days is gone.
export const freshSeconds = 3 * 86400;

/** Lines from a station to Praterstern without a change, for example S3. */
export function praterLines(station: string): string[] {
  return (stations.praterstern as Record<string, string[]>)[station] ?? [];
}

/** An ad without a street only pins its town, so never show or filter it as closer than about a kilometre. */
export function stationKm({ station_m, exact_pin }: Pick<StoredHome, 'station_m' | 'exact_pin'>) {
  return exact_pin ? station_m / 1000 : Math.max(1, Math.round(station_m / 1000));
}

export function rankUmland(rows: StoredHome[]) {
  const seen = new Set<string>();
  return rows.map(({ _id, station_m, exact_pin, processed_at: _, price_history: __, image_url = null, ...home }) => (
    { ...home, image_url, url: _id, exact: exact_pin, km: stationKm({ station_m, exact_pin }), prater: praterLines(home.station) }
  )).sort((a, b) => Number(b.exact) - Number(a.exact)).filter(home => {
    // Agents repeat a home under several headlines. Keep the one that names its street.
    const key = [home.postcode, home.price_total, Math.round(home.area_m2)].join('/');
    return !seen.has(key) && seen.add(key);
  }).sort((a, b) => a.km - b.km || a.price_total - b.price_total);
}
export type UmlandHome = ReturnType<typeof rankUmland>[number];

export function umlandFilters(params: Record<string, string | string[] | undefined>) {
  const positive = (key: string) => {
    const value = Number(params[key]);
    return Number.isFinite(value) && value > 0 ? value : null;
  };
  const station = positive('station');
  return {
    type: params.type === 'house' || params.type === 'apartment' ? params.type : null,
    maxPrice: positive('maxPrice'), minRooms: positive('minRooms'), minArea: positive('minArea'),
    station: station && stationLimits.includes(station) ? station : null,
    prater: params.prater === 'direct',
  };
}

export function filterUmland(homes: UmlandHome[], { type, maxPrice, minRooms, minArea, station, prater }: ReturnType<typeof umlandFilters>) {
  // One new building can advertise dozens of flats. Take one home per location in turn so it can't fill the page.
  const turns = new Map<string, number>();
  return homes.filter(home => (!type || home.kind === type) && (!maxPrice || home.price_total <= maxPrice)
    && (!minRooms || (home.rooms ?? 0) >= minRooms) && (!minArea || home.area_m2 >= minArea) && (!station || home.km <= station)
    && (!prater || home.prater.length > 0)).map(home => {
    const location = home.postcode + '/' + home.km;
    const turn = turns.get(location) ?? 0;
    turns.set(location, turn + 1);
    return { home, turn };
  }).sort((a, b) => a.turn - b.turn).map(({ home }) => home);
}

export function loadUmland(db: Db) {
  return purchaseTabs.read('umland-with-lines', async () => rankUmland(await db.collection<StoredHome>('umland_homes')
    .find({ processed_at: { $gte: Date.now() / 1000 - freshSeconds } }, { timeoutMS: 5000 }).toArray()));
}
