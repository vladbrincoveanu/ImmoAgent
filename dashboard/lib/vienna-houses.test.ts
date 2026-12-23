import { filterHouses, houseFilters, rankHouses } from './vienna-houses';

jest.mock('./default-tab-cache', () => ({ purchaseTabs: {} }));

const house = (_id: string, extra = {}) => ({ _id, source: 'wohnnet', title: _id, postcode: '1210', price_total: 700000, area_m2: 140, rooms: 5, ...extra });

test('a house on two websites shows once, the cheapest house comes first and filters combine', () => {
  const houses = rankHouses([house('a'), house('same', { area_m2: 140.2 }), house('cheap', { postcode: '1220', price_total: 400000, rooms: null })]);
  expect(houses.map(h => h.price_total)).toEqual([400000, 700000]);
  expect(filterHouses(houses, houseFilters({ district: '1210', maxPrice: '700000' }))).toHaveLength(1);
  expect(filterHouses(houses, houseFilters({ minRooms: '1' }))).toHaveLength(1);
  expect(filterHouses(houses, houseFilters({ district: 'x', maxPrice: '-1', minRooms: ['2', '3'] }))).toHaveLength(2);
});
