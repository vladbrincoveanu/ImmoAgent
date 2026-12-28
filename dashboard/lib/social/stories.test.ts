import type { PriceCut } from '../price-cuts';
import { caption, comparison } from './stories';

test('a comparison is dated in Vienna, sorted and sourced from three distinct districts with one asking price', () => {
  const time = Date.parse('2026-12-27T23:30:00Z');
  const cut = (postcode: string, area: number, price = 299000) => ({
    id: postcode, postcode, area, price, rooms: 2, source: 'Example',
  }) as PriceCut;
  const rows = [cut('1230', 84.18), cut('1230', 60), cut('1150', 62.19), cut('1180', 45, 300000)];
  expect(comparison(rows, time)).toBeNull();
  const result = comparison([...rows, cut('1180', 52)], time)!;
  expect(result.list.map(item => item.no)).toEqual([18, 15, 23]);
  expect(caption(result)).toContain('32,18 m² Unterschied');
  expect(caption(result)).toContain('299.000 €');
  expect(caption(result)).toContain('28.12.2026. Quellen · Example.');
});

test('commute captions count both journeys and the chosen number of office days', () => {
  const example = caption({ mode: 'ride', minutes: 20, days: 5, extra: 'Ein Zimmer mehr' });
  expect(example).toContain('3 Std. 20 Min.');
  expect(example).toContain('200 Min. pro Woche');
});
