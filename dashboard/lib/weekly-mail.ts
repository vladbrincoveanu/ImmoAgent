/*
 * The layout and styles below are adapted from PostHog's weekly digest email:
 * https://github.com/PostHog/posthog/blob/master/products/web_analytics/backend/templates/email/web_analytics_weekly_digest.html
 *
 * Copyright (c) 2020-2026 PostHog Inc.
 *
 * Permission is hereby granted, free of charge, to any person obtaining a copy
 * of this software and associated documentation files (the "Software"), to deal
 * in the Software without restriction, including without limitation the rights
 * to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
 * copies of the Software, and to permit persons to whom the Software is
 * furnished to do so, subject to the following conditions:
 *
 * The above copyright notice and this permission notice shall be included in all
 * copies or substantial portions of the Software.
 *
 * THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
 * IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
 * FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
 * AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
 * LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
 * OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
 * SOFTWARE.
 */
import { eur } from './financing';
import { brand, site } from './site';

export type WeeklyHome = {
  title: string; place: string; url: string; photo: string | null;
  price: number; area: number; rooms: number | null;
  /** Percent above or below the district's median asking price per m², if it can be compared. */
  change: number | null;
  facts: string[];
};
export type WeeklySection = { name: string; url: string; note: string; homes: WeeklyHome[] };

const escape = (value: string) => value.replace(/[&<>"']/g, char => '&#' + char.charCodeAt(0) + ';');
const versus = (change: number) => change === 0 ? 'at district median'
  : Math.abs(change) + '% ' + (change < 0 ? 'below' : 'above') + ' district median';
const tagged = (url: string) => {
  const link = new URL(url);
  if (link.origin === site) link.searchParams.set('utm_source', 'weekly_email');
  return link.href;
};

function metric(label: string, value: string, change: number | null = null) {
  return `<td align="center" style="padding:8px 4px;vertical-align:top">
    <div style="font-size:13px;color:#6b7280;margin-bottom:4px">${label}</div>
    <div style="font-size:17px;font-weight:bold;color:#111827;white-space:nowrap">${escape(value)}</div>
    ${change == null ? '' : `<div style="font-size:12px;color:${change < 0 ? '#21655c' : '#6b7280'}">${versus(change)}</div>`}
  </td>`;
}

function card(home: WeeklyHome) {
  const url = escape(tagged(home.url));
  return `<div style="background-color:#ffffff;border-radius:8px;padding:20px;margin-bottom:8px">
    ${home.photo ? `<a href="${url}"><img src="${escape(home.photo)}" alt="${escape('Photo of ' + home.title)}" width="520"
      style="display:block;width:100%;height:auto;max-height:320px;object-fit:cover;border-radius:4px;margin-bottom:16px" /></a>` : ''}
    <h3 style="margin:0 0 4px 0;font-size:18px;line-height:1.3"><a href="${url}" style="color:#111827;text-decoration:none">${escape(home.title)}</a></h3>
    <p style="margin:0 0 12px 0;font-size:14px;color:#6b7280">${escape(home.place)}</p>
    <table width="100%" cellpadding="0" cellspacing="0" border="0" style="border-top:1px solid #f3f4f6;border-bottom:1px solid #f3f4f6"><tr>
      ${metric('Price', eur(home.price))}${metric('Size', home.area + ' m²')}${home.rooms ? metric('Rooms', String(home.rooms)) : ''}${
        metric('Per m²', eur(home.price / home.area), home.change)}
    </tr></table>
    <p style="margin:12px 0 0 0;font-size:14px;color:#374151">${home.facts.map(escape).join(' · ')}</p>
  </div>`;
}

const rule = (width: string) => `<td style="width:${width};vertical-align:middle"><div style="height:1px;background-color:#d1d5db"></div></td>`;

function block({ name, url, note, homes }: WeeklySection) {
  const link = escape(tagged(url));
  // Buyers name their searches. Keep a short name on one line and let a long one wrap.
  const short = name.length <= 26;
  const line = rule(short ? '50%' : '8%');
  return `<div style="margin-bottom:40px">
    <table width="100%" cellpadding="0" cellspacing="0" border="0" style="margin-bottom:12px"><tr>
      ${line}<td align="center" style="padding:0 16px;vertical-align:middle${short ? ';white-space:nowrap' : ''}"><a href="${link}"
        style="font-size:18px;font-weight:600;color:#111827;text-decoration:none">${escape(name)}</a></td>${line}
    </tr></table>
    ${homes.map(card).join('')}
    <table width="100%" cellpadding="0" cellspacing="0" border="0" style="margin-top:12px"><tr><td align="center">
      <a href="${link}" style="display:inline-block;padding:12px 24px;background-color:#1f1f1f;color:#ffffff;text-decoration:none;border-radius:6px;font-size:15px;font-weight:500">See more like these</a>
      ${note && `<p style="margin:12px 0 0 0;font-size:13px;color:#6b7280">${escape(note)}</p>`}
    </td></tr></table>
  </div>`;
}

/** One weekly email, as HTML and as plain text with the same facts. */
export function weeklyMail(name: string, sections: WeeklySection[], unsubscribe: string) {
  const homes = sections.flatMap(section => section.homes);
  const [first] = homes;
  const lowest = eur(Math.min(...homes.map(home => home.price)));
  const subject = homes.length === 1 ? `A home for you this week, ${lowest}` : `${homes.length} homes for you this week, from ${lowest}`;
  const intro = homes.length === 1 ? 'This home for sale is the best fit we have for you this week.'
    : `These ${homes.length} homes for sale are the best fit we have for you this week.`;
  const advice = 'Ads change quickly. Check the full price and the handover date with the seller before you arrange a viewing.';
  const reason = `You get this on Thursdays because you turned on the weekly email in your ${brand} account.`;
  const account = site + '/account#weekly';
  const footer = 'color:#6b7280;text-decoration:underline';
  const html = `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8" /><meta name="viewport" content="width=device-width, initial-scale=1" />
<meta name="color-scheme" content="light" /><title>${escape(subject)}</title></head>
<body style="margin:0;padding:0;background-color:#f3f4f0">
<div style="display:none;font-size:0;max-height:0;line-height:0">${escape([first.place, first.area + ' m²', eur(first.price)].join(' · '))}</div>
<table width="100%" cellpadding="0" cellspacing="0" border="0" style="background-color:#f3f4f0"><tr><td align="center">
<table width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:600px;margin:15px auto;font-family:'Helvetica Neue',helvetica,sans-serif;font-size:16px;line-height:1.4;color:#2d2d2d"><tr><td align="left" style="padding:0 20px">
  <h1 style="margin:16px 0 30px 0;font-size:24px;text-align:center"><a href="${tagged(site)}" style="color:#111827;text-decoration:none">${brand}</a></h1>
  <p style="font-size:17px;color:#374151;margin:0 0 12px 0">Hi ${escape(name)},</p>
  <p style="font-size:17px;color:#374151;margin:0 0 24px 0">${intro}</p>
  ${sections.map(block).join('')}
  <p style="font-size:15px;color:#374151;margin:0 0 12px 0">${advice}</p>
  <p style="font-size:15px;color:#374151;margin:0 0 24px 0">Not what you’re looking for? Reply and tell us what’s off, or <a href="${account}" style="color:#111827">change your saved searches</a>.</p>
  <p style="font-size:13px;color:#6b7280;margin:0 0 24px 0;text-align:center">${reason}<br />
    <a href="${escape(unsubscribe)}" style="${footer}">Unsubscribe</a> · <a href="${account}" style="${footer}">Email settings</a> · <a href="${site}/legal#imprint" style="${footer}">Legal notice</a></p>
</td></tr></table></td></tr></table></body></html>`;
  const text = [`Hi ${name},`, intro, ...sections.flatMap(section => [section.name.toUpperCase(),
    ...section.homes.map(home => [home.title, home.place, [eur(home.price), home.area + ' m²', home.rooms && home.rooms + (home.rooms === 1 ? ' room' : ' rooms'),
      eur(home.price / home.area) + '/m²' + (home.change == null ? '' : ', ' + versus(home.change))].filter(Boolean).join(' · '),
    home.facts.join(' · '), tagged(home.url)].join('\n')),
    ['See more like these', tagged(section.url), section.note].filter(Boolean).join('\n')]),
  advice, 'Not what you’re looking for? Reply and tell us what’s off, or change your saved searches.\n' + account,
  reason + '\nUnsubscribe: ' + unsubscribe + '\nLegal notice: ' + site + '/legal#imprint'].join('\n\n');
  return { subject, html, text };
}
