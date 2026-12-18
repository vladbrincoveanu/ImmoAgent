import { renderToStaticMarkup } from 'react-dom/server';
import { CostComparison } from './ProPreview';

const flat = { id: 'new', postcode: '1220', rent: 630.18, funds: 6662.91, rooms: 2, area: 42.54 };
const duplicate = { ...flat, id: 'old' };

test.each([
  [flat, duplicate],
  [flat, { ...duplicate, rent: 630.181, funds: 6662.909 }],
  [{ ...flat, rent: 512.055 }, { ...duplicate, rent: 512.06 }],
])('identical displayed costs show guidance instead of a zero-gap comparison (%#)', (a, b) => {
  const html = renderToStaticMarkup(<CostComparison german={false} flats={[a, b]} />);
  expect(html).toContain('ask the provider');
  expect(html).not.toContain('<table');
});

test('equal rent still makes a useful comparison when contributions differ', () => {
  const other = { ...flat, id: 'other', funds: 0 };
  const html = renderToStaticMarkup(<CostComparison german flats={[flat, duplicate, other]} />);
  expect(html).toContain('/dashboard/listings/new');
  expect(html).toContain('/dashboard/listings/other');
  expect(html).toMatch(/<strong>6[.\s]662,91 €<\/strong>/);
  expect(html).not.toContain('Nächster Vergleich');
});

test('gaps use the displayed cents without changing the source listings', () => {
  const first = Object.freeze({ ...flat, rent: 630.184, funds: 6662.915 });
  const second = Object.freeze({ ...duplicate, rent: 630.185, funds: 6662.914 });
  const html = renderToStaticMarkup(<CostComparison german={false} flats={[first, second]} />);
  expect(html).toContain('<td>€630.18</td><td>€6,662.92</td>');
  expect(html).toContain('<td>€630.19</td><td>€6,662.91</td>');
  expect(html.match(/<strong>€0\.01<\/strong>/g)).toHaveLength(2);
});
