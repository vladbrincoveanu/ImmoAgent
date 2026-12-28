import { filterHouses, houseFilters, rankHouses, sortHouses } from './vienna-houses';

jest.mock('./default-tab-cache', () => ({ purchaseTabs: {} }));

const house = (_id: string, extra = {}) => ({ _id, source: 'wohnnet', title: _id, postcode: '1210', price_total: 700000, area_m2: 140, rooms: 5, ...extra });

test('a house on two websites shows once, the cheapest house comes first and filters combine', () => {
  const houses = rankHouses([house('a'), house('same', { area_m2: 140.2 }), house('cheap', { postcode: '1220', price_total: 400000, rooms: null })]);
  expect(houses.map(h => h.price_total)).toEqual([400000, 700000]);
  expect(filterHouses(houses, houseFilters({ district: '1210', maxPrice: '700000' }))).toHaveLength(1);
  expect(filterHouses(houses, houseFilters({ minRooms: '1' }))).toHaveLength(1);
  expect(filterHouses(houses, houseFilters({ district: 'x', maxPrice: '-1', minRooms: ['2', '3'] }))).toHaveLength(2);
});

test('a house keeps its first date after a new price or a second ad, and ties always sort the same way', () => {
  const title = 'Einfamilienhaus am Bach mit Garten und Garage';
  const ads = [house('b', { first_scraped_at: 900 }), house('a', { first_scraped_at: 800, area_m2: 150 }),
    house('relisted', { title, price_total: 650000, first_scraped_at: 950 })];
  const withdrawn = [house('old', { title, price_total: 690000, first_scraped_at: 100 }),
    house('copy', { first_scraped_at: 200 })];
  const houses = rankHouses(ads, withdrawn);
  expect(houses).toEqual(rankHouses(ads.toReversed(), withdrawn));
  expect(houses.map(h => [h.url, h.price_total, h.first_scraped_at])).toEqual(
    [['relisted', 650000, 100], ['a', 700000, 800], ['b', 700000, 200]]);
  expect(sortHouses(houses, 'date_desc').map(h => h.url)).toEqual(['a', 'b', 'relisted']);
  // A generic headline does not identify a house.
  const generic = { title: 'Einfamilienhaus' };
  expect(rankHouses([house('new', { ...generic, first_scraped_at: 900 })],
    [house('sold', { ...generic, price_total: 690000, first_scraped_at: 100 })])[0].first_scraped_at).toBe(900);
  expect(rankHouses([house('undated')])[0].first_scraped_at).toBeUndefined();
});

test('a same-price copy with another headline cannot make a repriced house new', () => {
  const title = 'Einfamilienhaus am Bach mit Garten und Garage';
  const original = house('a', { title, first_scraped_at: 100 });
  const repriced = house('b', { title, source: 'willhaben', price_total: 650000, first_scraped_at: 800 });
  const copy = house('c', { source: 'immoscout', first_scraped_at: 900 });
  for (const ads of [[original, repriced], [original, repriced, copy], [copy, repriced, original]]) {
    expect(rankHouses(ads).map(h => [h.price_total, h.first_scraped_at])).toEqual([[650000, 100], [700000, 100]]);
  }

  // The withdrawn ad matches the other headline, which only the same-price copy carries.
  const second = 'Modernes Haus mit Doppelgarage und Garten am Bach';
  const withdrawn = [house('old', { title: second, price_total: 690000, first_scraped_at: 100 })];
  const bridged = [{ ...original, first_scraped_at: 900 }, repriced, { ...copy, title: second }];
  expect(rankHouses(bridged, withdrawn).map(h => h.first_scraped_at)).toEqual([100, 100]);
});

test.each([false, true])('a blank copy cannot bring back a let or leased-land house (blank first: %s)', first => {
  const rows = [house('blank'), house('told', { purchase_description: 'Superädifikat, vermietet bis 30.06.2028.' })];
  if (!first) rows.reverse();
  expect(rankHouses(rows)).toEqual([]);
  expect(rankHouses(rows, [], { includeIndefinitelyRented: true })).toEqual([]);
  expect(rankHouses(rows, [], { includeLeasehold: true, includeIndefinitelyRented: true }))
    .toMatchObject([{ status: 'Leased land · Let until 30.06.2028' }]);
  expect(rankHouses([house('new', { purchase_description: 'Übergabe Q4/2098' })])).toMatchObject([{ status: 'Planned handover · Q4 2098' }]);
});

test('a blank repriced copy keeps the tenancy and date without merging the asking prices', () => {
  const title = 'Einfamilienhaus am Bach mit Garten und Garage';
  const letHome = house('a', { title, first_scraped_at: 100, purchase_description: 'Vermietet bis 30.06.2028.' });
  const repost = house('b', { title, source: 'willhaben', price_total: 650000, first_scraped_at: 900 });
  expect(rankHouses([letHome, repost])).toEqual([]);
  expect(rankHouses([letHome, repost], [], { includeIndefinitelyRented: true }))
    .toMatchObject([650000, 700000].map(price_total => ({ price_total, first_scraped_at: 100, status: 'Let until 30.06.2028' })));
  // The same publisher offering two prices could be selling two different houses.
  expect(rankHouses([letHome, { ...repost, source: letHome.source }])).toMatchObject([{ url: 'b', first_scraped_at: 900 }]);
});
