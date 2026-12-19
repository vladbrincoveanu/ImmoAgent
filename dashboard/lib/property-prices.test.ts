import { priceTimeline, propertyPrices } from './property-prices';

test('an overlapping copy does not reorder an undated change', async () => {
  const ad = { property_id: 'test', area_m2: 80, first_scraped_at: 1760000000, price_total: 420000,
    price_history: [{ price_total: 460000 }, { price_total: 445000, recorded_at: 1760010000 }] };
  const alias = { ...ad };
  const db = { collection: () => ({ find: () => ({ limit: () => ({ toArray: async () => [alias] }) }) }) };
  const [offer] = await propertyPrices(db as never, ad);
  expect(offer.asks.map(a => a.price)).toEqual([460000, 445000, 420000]);
  const [same] = await propertyPrices(db as never, { ...ad, price_history: [],
    first_scraped_at: 1760005000, processed_at: 1760020000 });
  expect(same.asks.at(-1)).toEqual({ price: 420000, at: 1760005000000 });
  alias.price_total = 430000;
  const undated = { ...ad, processed_at: 1760020000, price_history: ad.price_history.map(({ price_total }) => ({ price_total })) };
  const [combined] = await propertyPrices(db as never, undated);
  expect(combined.asks.map(a => a.price)).toEqual([460000, 445000, 430000, 420000]);
});

test('a later confirmation dates a return to a prior ask regardless of alias order', async () => {
  const first = 1760000000;
  const row = { property_id: 'test', area_m2: 80, price_total: 420000, first_scraped_at: first, processed_at: first + 40 };
  const copies = [{ ...row, first_scraped_at: first + 30 }, { ...row, first_scraped_at: first + 20, price_total: 430000 }];
  const db = { collection: () => ({ find: () => ({ limit: () => ({ toArray: async () => copies }) }) }) };
  for (const order of [1, -1]) {
    copies.sort((a, b) => order * (a.first_scraped_at - b.first_scraped_at));
    const [offer] = await propertyPrices(db as never, row);
    expect(offer.asks).toEqual([{ price: 420000, at: first * 1000 }, { price: 430000, at: (first + 20) * 1000 },
      { price: 420000, at: (first + 30) * 1000 }]);
  }
});

test('a publisher can hide a price and later disclose it again', () => {
  const first = 1760000000;
  const history = priceTimeline({
    area_m2: 80, price_at_scrape: 350000, price_total: 340000, first_scraped_at: first,
    price_history: [
      { price_total: 350000, recorded_at: new Date((first + 60) * 1000) },
      { price_total: null, price_on_request: true, recorded_at: (first + 120) * 1000 },
    ],
    processed_at: first + 180,
  });
  expect(history?.asks).toEqual([
    { price: 350000, at: first * 1000 },
    { price: null, at: (first + 60) * 1000 },
    { price: 340000, at: (first + 120) * 1000 },
  ]);
  expect(history?.checked).toBe((first + 180) * 1000);
});

test('missing prices, charges and duplicates do not become asking prices', () => {
  const row = { area_m2: 90, price_total: null, price_history: [{ price_total: 200 }, { price_total: 410000 },
    { price_total: 410000 }] };
  expect(priceTimeline(row)).toBeNull();
  expect(priceTimeline({ ...row, price_on_request: true })?.asks.map(a => a.price)).toEqual([410000, null]);
  const relisted = priceTimeline({ area_m2: 90, price_total: 389000, first_scraped_at: 1794862313,
    price_history: [{ price_total: 399000, recorded_at: 1793296989 }] });
  expect(relisted?.asks).toEqual([{ price: 399000, at: null }, { price: 389000, at: 1793296989000 }]);
});
