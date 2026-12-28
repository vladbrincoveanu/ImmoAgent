import { expect, test } from '@playwright/test';
import { ObjectId } from 'mongodb';
import { seedListings } from './listings-fixture';

// The agreed limit, stated here so that a change to the app's own constant fails this test.
const cap = 20;
const now = Math.floor(Date.now() / 1000);
// The street is not in Vienna's address register, so a home keeps the publisher pin given here
// and its house number alone names the building.
const flat = (house: number, price_total: number, more: object = {}) => {
  const _id = new ObjectId();
  return {
    _id, url: 'https://fixture.invalid/map-limit/' + _id, title: 'Map limit flat ' + price_total, source_enum: 'willhaben',
    bezirk: '1020' as string | null, address: `Kartentestgasse ${house}, 1020 Wien`, unit_number: '1', price_total, area_m2: 70, rooms: 3,
    coordinate_source: 'publisher', coordinates: null as { lat: number; lon: number } | null,
    image_url: '/vienna-small.webp', processed_at: now, first_scraped_at: now - 86400, url_is_valid: true,
    estimated_down_pct: 20, estimated_equity_eur: price_total / 5, bank_score_confidence: 'high', ...more,
  };
};
// Five columns of five buildings each. Prices rise by house number, so the last column is past the limit.
const spot = (i: number) => ({ lat: 48.2203 + i % 5 * .0006, lon: 16.382 + Math.floor(i / 5) * .003 });
const inside = Array.from({ length: 25 }, (_, i) => flat(i + 1, 300000 + i * 5000, { coordinates: spot(i) }));
const outside = Array.from({ length: 22 }, (_, i) => flat(i + 1, 210000 + i * 1000, {
  bezirk: '1100', address: `Kartentestgasse ${i + 1}, 1100 Wien`, coordinates: { lat: 48.174 + i * .0001, lon: 16.376 } }));
const units = [
  flat(3, 312000, { unit_number: '2', coordinates: spot(2) }),
  flat(3, 308000, { unit_number: '3', coordinates: spot(2) }),
  // The cheapest home in the building misses the buyer's filter.
  flat(3, 250000, { unit_number: '4', coordinates: spot(2), rooms: 2 }),
  // This one matches and is cheaper too, but its own pin is just outside every box.
  flat(3, 290000, { unit_number: '5', coordinates: { lat: 48.2185, lon: 16.385 } }),
];
// One ad names only its district, the other not even that. The map has no point of their own for them.
const unmapped = [flat(0, 200000, { address: '1020 Wien', coordinate_source: undefined }),
  flat(0, 201000, { address: 'Wien', bezirk: null, coordinate_source: undefined })];
const homes = [...units, ...inside, ...outside, ...unmapped];
seedListings(() => homes);

const large = [48.22, 16.38, 48.224, 16.4];
const small = [48.22, 16.393, 48.224, 16.395];
const empty = [48.23, 16.38, 48.234, 16.4];

/** What the API must return, worked out from the fixture alone. */
function expected(box?: number[]) {
  const buildings = new Map<string, { _id: string; unit_count: number; lowest_owner_price: number }>();
  const matches = homes.filter(home => home.rooms >= 3 && (!box || (home.coordinates &&
    home.coordinates.lat >= box[0] && home.coordinates.lon >= box[1] &&
    home.coordinates.lat <= box[2] && home.coordinates.lon <= box[3])));
  for (const home of matches.sort((a, b) => a.price_total - b.price_total)) {
    const building = buildings.get(home.address);
    if (building) building.unit_count++;
    else buildings.set(home.address, { _id: String(home._id), unit_count: 1, lowest_owner_price: home.price_total });
  }
  return [...buildings.values()];
}

test('a free map search applies the area, filters and building groups before its limit', async ({ request }) => {
  const search = async (path: string, box?: number[]) => {
    const response = await request.get(`/api/listings/${path}?sort=price_asc&min_rooms=3` + (box ? '&bounds=' + box : ''));
    expect(response.status()).toBe(200);
    const { listings, locked } = await response.json();
    return { listings, locked, homes: listings.map(({ _id, unit_count, lowest_owner_price }: Record<string, unknown>) =>
      ({ _id, unit_count, lowest_owner_price })) };
  };

  const city = await search('map', large);
  expect(expected(large)).toHaveLength(25);
  expect(city.homes).toEqual(expected(large).slice(0, cap));
  expect(new Set(city.listings.map((home: { address: string }) => home.address)).size).toBe(cap);
  expect(city.locked).toBe(true);
  // The representative is the cheapest matching unit in the area, not the cheaper two-room or off-screen flat.
  expect(city.listings.find((home: { address: string }) => home.address === units[0].address)).toMatchObject({
    _id: String(units[1]._id), price_total: 308000, unit_count: 3, lowest_owner_price: 308000 });

  const near = await search('map', small);
  expect(near.homes).toEqual(expected(small));
  expect(near.homes).toHaveLength(5);
  expect(near.locked).toBe(false);
  expect(await search('map', empty)).toMatchObject({ listings: [], locked: false });

  // Homes without a point of their own stay out of every area above, but the list still shows them.
  const list = await search('top');
  expect(list.homes).toEqual(expected().slice(0, cap));
  expect(list.listings.slice(0, 2)).toMatchObject([
    { _id: String(unmapped[0]._id), coordinate_source: 'district' },
    { _id: String(unmapped[1]._id), coordinate_source: 'none', coordinates: null },
  ]);
});
