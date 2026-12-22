import { filterUmland, praterLines, rankUmland, umlandFilters } from './umland';

jest.mock('./default-tab-cache', () => ({ purchaseTabs: {} }));

const home = (_id: string, extra = {}) => ({ _id, kind: 'house' as const, title: _id, postcode: '2500', town: 'Baden',
  price_total: 400000, area_m2: 120, rooms: 4, station: 'Baden', station_m: 700, exact_pin: true, processed_at: 1, ...extra });

const homes = rankUmland([
  home('far', { station_m: 2400, price_total: 1 }),
  home('town-pin', { station_m: 150, exact_pin: false, price_total: 2 }),
  home('far-repost', { station_m: 1900, exact_pin: false, price_total: 1 }),
  home('near'), home('repost', { area_m2: 120.3 }),
  home('flat', { kind: 'apartment', rooms: null, station_m: 900, price_total: 250000 }),
]);
const urls = (params: Record<string, string | string[]>) => filterUmland(homes, umlandFilters(params)).map(h => h.url);

test('a pin on the town never ranks as closer than a street address', () => {
  expect(homes.map(h => [h.url, h.km])).toEqual([['near', .7], ['flat', .9], ['town-pin', 1], ['far', 2.4]]);
});

test('one large building does not push the other towns off the page', () => {
  const block = [1, 2, 3].map(n => home('unit-' + n, { station_m: 300, price_total: n }));
  const order = filterUmland(rankUmland([...block, home('elsewhere')]), umlandFilters({}));
  expect(order.map(h => h.url)).toEqual(['unit-1', 'elsewhere', 'unit-2', 'unit-3']);
});

test('only stations north of the Praterstern closure count as direct', () => {
  expect(praterLines('Stockerau')).toEqual(['S3', 'S4', 'REX3']);
  expect(['Mödling', 'Baden', 'Schwechat'].map(name => praterLines(name).length > 0)).toEqual([false, false, false]);
  const rows = rankUmland([home('south'), home('north', { postcode: '2000', station: 'Stockerau' })]);
  expect(filterUmland(rows, umlandFilters({ prater: 'direct' })).map(h => h.url)).toEqual(['north']);
});

test('filters combine and unusable values are ignored', () => {
  expect(urls({ station: '1' })).toEqual(['near', 'flat', 'town-pin']);
  expect(urls({ type: 'apartment', maxPrice: '300000' })).toEqual(['flat']);
  expect(urls({ minRooms: '1' })).not.toContain('flat');
  expect(urls({ station: '3', maxPrice: '-1', minRooms: 'x', type: ['house', 'x'] })).toHaveLength(4);
});
