import { mixHomes } from './mix-homes';
import type { ListingBase } from './types';
import type { House } from './vienna-houses';

const flats = [[1, 100], [2, 200], [3, 300], [4, 400]].map(([i, price_total]) => ({ _id: 'flat' + i, price_total })) as unknown as ListingBase[];
const houses = [150, 350, 900].map(price_total => ({ url: 'house' + price_total, price_total })) as House[];
const order = (...input: Parameters<typeof mixHomes>) => mixHomes(...input).map(card => card.house?.url ?? card.listing!._id);

test('price order compares apartments and houses, and later houses wait for the apartments before them', () => {
  expect(order(flats, houses, 'price_asc', true)).toEqual(['flat1', 'house150', 'flat2', 'flat3', 'house350', 'flat4']);
  expect(order(flats, houses, 'price_asc', false).at(-1)).toBe('house900');
  // The full price of flat4 is unknown, so it comes last.
  expect(order([...flats.slice(0, 3), { ...flats[3], package_eur: null }], houses, 'price_asc', true).slice(-2)).toEqual(['house900', 'flat4']);
  expect(order([...flats].reverse(), [...houses].reverse(), 'price_desc', true)).toEqual(
    ['house900', 'flat4', 'house350', 'flat3', 'flat2', 'house150', 'flat1']);
});

test('orders without a comparable value show a house after every two apartments', () => {
  expect(order(flats, houses, 'score_desc', true)).toEqual(['flat1', 'flat2', 'house150', 'flat3', 'flat4', 'house350']);
  expect(order(flats, houses, 'date_desc', false).at(-1)).toBe('house900');
  expect(order([], houses, 'score_desc', true)).toHaveLength(3);
});
