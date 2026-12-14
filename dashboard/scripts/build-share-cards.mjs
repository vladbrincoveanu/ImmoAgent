// Run from dashboard with node scripts/build-share-cards.mjs.
import { writeFile } from 'node:fs/promises';
import { createElement as h } from 'react';
import { ImageResponse } from 'next/og.js';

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

function card(de) {
  const street = h('svg', { width: 590, height: 630, viewBox: '0 0 590 630', style: { position: 'absolute', right: 0, top: 0 } },
    h('circle', { cx: 300, cy: 219, r: 150, fill: '#ffc965' }),
    facade(24, 408, 172, '#e1b689', '#fae5c4', 2, 3),
    facade(196, 280, 222, red, '#ffe4be', 4, 4),
    facade(418, 344, 186, '#e79062', '#fff1d7', 3, 3));
  const headline = de ? ['Wohnungsalarm', 'für Wien'] : ['Vienna', 'co-op alerts'];
  return box({ width: '100%', height: '100%', background: paper, flexDirection: 'column', color: ink, padding: '56px 66px' },
    street,
    box({ alignItems: 'center', fontSize: 36, fontWeight: 700, letterSpacing: '-1.5px' }, mark, box({ marginLeft: 12 }, 'ImmoScouter')),
    box({ flexDirection: 'column', fontWeight: 700, fontSize: de ? 76 : 96, lineHeight: 1.06, letterSpacing: '-4px', marginTop: 86 },
      box({}, headline[0]), box({}, headline[1], box({ color: red }, '.'))),
    box({ flexDirection: 'column', fontSize: 32, lineHeight: 1.25, letterSpacing: '-0.7px', marginTop: 40 },
      box({}, de ? 'Miete und Finanzierungsbeitrag' : 'Compare monthly rent and'),
      box({}, de ? 'kostenlos vergleichen' : 'upfront contributions for free')));
}

for (const language of ['en', 'de']) {
  const image = new ImageResponse(card(language === 'de'), { width: 1200, height: 630 });
  await writeFile(`public/coop-${language}.png`, Buffer.from(await image.arrayBuffer()));
}
