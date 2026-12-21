import { renderToStaticMarkup } from 'react-dom/server';
import { PriceHistory } from './PriceHistory';

jest.mock('./PriceHistory.module.css', () => ({}));

const day = (n: number) => Date.UTC(2026, 11, n, 12);
const chart = (asks: Array<{ at: number | null; price: number | null }>, checked = day(21)) => {
  const html = renderToStaticMarkup(<PriceHistory
    sources={[{ source: 'willhaben', url: null, archived: false, checked, asks }]} />);
  return html.match(/<svg[\s\S]*<\/svg>/)?.[0] ?? null;
};
const lines = (svg: string | null) => svg?.match(/x1="[\d.]+%" x2="[\d.]+%"/g);

test('an unchanged price is a flat line from the first sighting to the last check', () => {
  const svg = chart([{ at: day(14), price: 276199 }]);
  expect(lines(svg)).toEqual(['x1="0%" x2="100%"']);
  expect(svg).toContain('>14 Dec 2026<');
  expect(svg).toContain('>21 Dec 2026<');
});

test('a hidden price leaves a gap and an undated first price starts earlier', () => {
  expect(lines(chart([{ at: day(11), price: 350000 }, { at: day(13), price: null }, { at: day(16), price: 340000 }])))
    .toEqual(['x1="0%" x2="20%"', 'x1="50%" x2="100%"']);
  const relisted = chart([{ at: null, price: 399000 }, { at: day(14), price: 389000 }]);
  expect(lines(relisted)).toHaveLength(3);
  expect(relisted).toContain('>Earlier<');
});

test('no chart without a day of dated observations', () => {
  expect(chart([{ at: day(21), price: 276199 }])).toBeNull();
  expect(chart([{ at: day(11), price: 350000 }, { at: null, price: 340000 }])).toBeNull();
});
