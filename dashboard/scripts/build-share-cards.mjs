// Run from dashboard with node scripts/build-share-cards.mjs.
import { readFile, writeFile } from 'node:fs/promises';
import { createElement as h } from 'react';
import { ImageResponse } from 'next/og.js';

const { name, site } = JSON.parse(await readFile(new URL('../lib/brand.json', import.meta.url), 'utf8'));
const ink = '#201e1a';
const red = '#d92b21';
const paper = '#faf7ef';
const box = (style, ...children) => h('div', { style: { display: 'flex', ...style } }, ...children);
const mark = h('svg', { width: 43, height: 43, viewBox: '0 0 32 32' },
  h('path', { fill: red, d: 'M1 12 13 3v26H1zm15-9 7 5.25V29h-7zm10 7.5 5 3.75V29h-5z' }));

// Viennese street elevation with mansard roofs, double casements and arched doors.
function facade(x, top, width, colour, trim, floors, columns) {
  const pitch = (width - 20) / columns;
  const shapes = [];
  const rect = (x, y, width, height, fill, rx = 0) =>
    shapes.push(h('rect', { x, y, width, height, rx, fill }));
  rect(26, -48, 14, 38, ink);
  shapes.push(h('path', { d: `M0 0L22 -37H${width - 22}L${width} 0Z`, fill: ink }));
  rect(0, 0, width, 640 - top, colour);
  rect(0, 0, width, 5, trim);
  rect(0, 5, width, 4, '#32241f');
  for (let col = 0; col < columns; col++) {
    const cx = 10 + pitch * (col + .5);
    rect(cx - 8, -23, 16, 18, trim);
    rect(cx - 5, -20, 10, 15, ink);
    for (let floor = 0; floor < floors; floor++) {
      const y = 33 + floor * 64;
      rect(cx - 14, y - 5, 28, 42, trim);
      rect(cx - 10, y, 20, 33, ink);
      rect(cx - 1, y, 2, 33, trim);
      rect(cx - 10, y + 9, 20, 2, trim);
      rect(cx - 17, y + 36, 34, 3, trim);
    }
  }
  const base = 22 + floors * 64;
  rect(0, base, width, 5, trim);
  for (let y = base + 17; y < 630 - top; y += 14) rect(0, y, width, 1, trim);
  rect(width / 2 - 25, base + 16, 50, 124, trim, 25);
  rect(width / 2 - 20, base + 21, 40, 120, ink, 20);
  rect(width / 2 - 1, base + 21, 2, 120, trim);
  rect(width / 2 - 20, base + 42, 40, 2, trim);
  return h('g', { transform: `translate(${x},${top})` }, ...shapes);
}

function street(width, top) {
  return h('svg', { width, height: width * 630 / 590, viewBox: '0 0 590 630', style: { position: 'absolute', right: 0, top } },
    h('circle', { cx: 300, cy: 219, r: 150, fill: '#ffc965' }),
    facade(24, 408, 172, '#e1b689', '#fae5c4', 2, 3),
    facade(196, 280, 222, red, '#ffe4be', 4, 4),
    facade(418, 344, 186, '#e79062', '#fff1d7', 3, 3));
}

const wordmark = box({ alignItems: 'center', fontSize: 36, fontWeight: 700, letterSpacing: '-1.5px' },
  mark, box({ marginLeft: 12 }, name));

function card(de) {
  const headline = de ? ['Wohnungsalarm', 'für Wien'] : ['Vienna', 'co-op alerts'];
  return box({ width: '100%', height: '100%', background: paper, flexDirection: 'column', color: ink, padding: '56px 66px' },
    street(590, 0), wordmark,
    box({ flexDirection: 'column', fontWeight: 700, fontSize: de ? 76 : 96, lineHeight: 1.06, letterSpacing: '-4px', marginTop: 86 },
      box({}, headline[0]), box({}, headline[1], box({ color: red }, '.'))),
    box({ flexDirection: 'column', fontSize: 32, lineHeight: 1.25, letterSpacing: '-0.7px', marginTop: 40 },
      box({}, de ? 'Miete und Finanzierungsbeitrag' : 'Compare monthly rent and'),
      box({}, de ? 'kostenlos vergleichen' : 'upfront contributions for free')));
}

// The dated campaign in docs/mcp-launch.md compares these two listings.
function comparison(de) {
  const locale = de ? 'de-AT' : 'en-GB';
  const euro = n => new Intl.NumberFormat(locale, { style: 'currency', currency: 'EUR' }).format(n);
  const favoriten = { district: 'Favoriten', area: 67.56, rent: 878.03, contribution: 9569.12 };
  const simmering = { district: 'Simmering', area: 52.55, rent: 944.06, contribution: 18037.50 };
  const rentGap = euro(simmering.rent - favoriten.rent);
  const upfrontGap = euro(simmering.contribution - favoriten.contribution);
  const row = ({ district, area, rent, contribution }, color) =>
    box({ flexDirection: 'column', marginTop: 32, fontSize: 38 },
      box({ alignItems: 'center' }, district,
        box({ marginLeft: 18, color: '#615e57' }, area.toLocaleString(locale) + ' m²'),
        box({ marginLeft: 'auto', fontSize: 34 }, euro(rent) + (de ? '/Monat' : '/month'))),
      box({ alignItems: 'center', marginTop: 14, color, fontSize: 44 },
        box({ width: 645, background: '#e5ddcd', height: 34 },
          box({ width: 645 * contribution / simmering.contribution, background: color })),
        box({ marginLeft: 'auto' }, euro(contribution))));
  const headline = de
    ? [upfrontGap + ' mehr', 'Eigenmittel für die', 'kleinere Wohnung.']
    : ['The smaller flat', 'needed ' + upfrontGap, 'more upfront.'];
  return box({ width: '100%', height: '100%', flexDirection: 'column', background: 'white', color: ink },
    box({ height: 562, background: paper, flexDirection: 'column', padding: '56px 64px', overflow: 'hidden' },
      street(320, 221),
      box({ alignItems: 'center', justifyContent: 'space-between' }, wordmark,
        box({ color: '#615e57', fontSize: 28 }, de ? 'Wien · 13. Dezember 2026' : 'Vienna · 13 December 2026')),
      box({ flexDirection: 'column', marginTop: 114, fontSize: de ? 76 : 80, lineHeight: 1.08, letterSpacing: '-3px' },
        ...headline.map((line, i) => box({ color: i === (de ? 0 : 1) ? red : ink }, line)))),
    box({ flexDirection: 'column', padding: '50px 64px', flexGrow: 1, fontSize: 36 },
      box({ borderBottom: '2px solid #d5cfc6', paddingBottom: 26, color: '#615e57' },
        de ? 'Finanzierungsbeitrag im Vergleich' : 'Upfront contributions for two Vienna co-ops'),
      row(favoriten, ink),
      row(simmering, red),
      box({ borderTop: '2px solid #d5cfc6', marginTop: 46, paddingTop: 30, fontSize: 32 },
        de ? `Bei der Monatsmiete lagen nur ${rentGap} dazwischen.` : `The monthly rents were just ${rentGap} apart.`)),
    box({ background: ink, color: paper, padding: '38px 64px 46px', flexDirection: 'column', fontSize: 44 },
      de ? 'Wiener Wohnungen kostenlos vergleichen' : 'Compare Vienna co-ops for free',
      box({ marginTop: 12, color: '#ffe4be', fontSize: 34 }, new URL(site).host + (de ? '/de' : ''))));
}

async function render(path, content, width, height) {
  const image = new ImageResponse(content, { width, height });
  await writeFile(path, Buffer.from(await image.arrayBuffer()));
}

for (const language of ['en', 'de']) {
  await render(`public/immo-wien-${language}.png`, card(language === 'de'), 1200, 630);
  await render(`../docs/marketing/vienna-${language}.png`, comparison(language === 'de'), 1080, 1350);
}
