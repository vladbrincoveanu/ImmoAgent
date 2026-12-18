import { renderToStaticMarkup } from 'react-dom/server';
import { BetaOffer } from './BetaOffer';

test.each([
  { compact: true, german: false, label: 'Subscribe to Pro' },
  { compact: false, german: false, label: 'Subscribe to Pro' },
  { compact: true, german: true, label: 'Abo starten' },
])('offers Pro directly when checkout is open ($label, compact=$compact)', ({ compact, german, label }) => {
  const html = renderToStaticMarkup(<BetaOffer checkout remaining={1} compact={compact} german={german} />);
  expect(html).toContain(`>${label}</button>`);
  expect(html).not.toContain('type="email"');
  expect(html).not.toMatch(/>[^<]*\bbeta\b/i);
});

test('a full plan switches to the waitlist even when checkout is configured', () => {
  const html = renderToStaticMarkup(<BetaOffer checkout remaining={0} />);
  expect(html).toContain('>Join waitlist</button>');
  expect(html).toContain('type="email"');
});
