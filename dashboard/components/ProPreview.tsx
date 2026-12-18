'use client';

import { useState } from 'react';
import { districts } from '@/lib/district-names';

type Flat = { postcode: string; rent: number; funds: number; rooms: number; area: number; id: string };
const sample = { postcode: '1020', rent: 845, funds: 7600, rooms: 3, area: 74 };

function format(de: boolean) {
  const locale = de ? 'de-AT' : 'en-GB';
  const number = new Intl.NumberFormat(locale, { maximumFractionDigits: 2 });
  const cents = new Intl.NumberFormat(locale, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const money = (amount: number) => {
    const value = (Math.round(amount * 100) % 100 ? cents : number).format(amount);
    return de ? value + ' €' : '€' + value;
  };
  const district = (postcode: string) => districts[Number(postcode.slice(1, 3)) - 1];
  const size = ({ rooms, area }: typeof sample) =>
    `${number.format(rooms)} ${de ? 'Zimmer' : rooms === 1 ? 'room' : 'rooms'} · ${number.format(area)} m²`;
  return { money, district, size };
}

export function ProPreview({ flat, german: de }: { flat?: Flat; german: boolean }) {
  const [ask, setAsk] = useState(false);
  const { money, district, size } = format(de);
  const home = flat ?? sample;
  const { postcode, rent, funds } = home;
  const budget = money((Math.floor(rent / 100) + 1) * 100);
  return (
    <div className="pro-example" aria-label={de ? 'Pro-Beispiele' : 'Pro examples'} role="group">
      <div className="example-modes">
        <button type="button" aria-pressed={!ask} onClick={() => setAsk(false)}>
          <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
            <path d="M5 10a7 7 0 0 1 14 0c0 5 2 5 2 7H3c0-2 2-2 2-7ZM10 21h4" />
          </svg>
          {de ? 'Suchauftrag' : 'Co-op alert'}
        </button>
        <button type="button" aria-pressed={ask} onClick={() => setAsk(true)}>
          <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round" aria-hidden="true">
            <path d="M4 4h16v13H9l-5 4zM8 9h8m-8 4h5"/>
          </svg>
          {de ? 'MCP fragen' : 'Ask via MCP'}
        </button>
      </div>
      <div className="example-body" aria-live="polite">
        {ask ? <>
          <p>{de ? `„Wie hoch ist der Beitrag bei einer Miete unter ${budget} in ${postcode}?“`
            : `“What’s the upfront contribution for a co-op under ${budget} in ${postcode}?”`}</p>
          <span>{de ? `Bei ${money(rent)} Monatsmiete liegt der Finanzierungsbeitrag für diese Wohnung bei ${money(funds)}.`
            : `One match at ${money(rent)}/month lists a ${money(funds)} contribution.`}</span>
        </> : <>
          <p>{postcode} {district(postcode)}</p>
          <span>{size(home)}</span>
          <dl>
            <div><dt>{de ? 'Miete' : 'Monthly rent'}</dt><dd>{money(rent)}<small>{de ? '/Monat' : '/month'}</small></dd></div>
            <div><dt>{de ? 'Finanzierungsbeitrag' : 'Upfront contribution'}</dt><dd>{money(funds)}</dd></div>
          </dl>
        </>}
      </div>
      <div className="example-foot">
        <span>{flat ? (de ? 'Beispiel mit Inserat' : 'Listing example') : (de ? 'Fiktives Beispiel' : 'Illustrative example')}</span>
        {flat && <a href={'/dashboard/listings/' + flat.id}>{de ? 'Zur Wohnung' : 'View this flat'} <span aria-hidden="true">↗</span></a>}
      </div>
    </div>
  );
}

// Use the same decimal rounding as the displayed amounts, including half cents.
const euros = new Intl.NumberFormat('en-GB', { useGrouping: false, maximumFractionDigits: 2 });

// The feed is newest first. Return a copy of the newest listing for each
// cost combination, with rent and funds rounded to cents so the gaps match
// the table. The original listings retain their full precision.
function distinctCosts(flats: Flat[]) {
  const costs = new Map<string, Flat>();
  for (const flat of flats) {
    const rent = Number(euros.format(flat.rent));
    const funds = Number(euros.format(flat.funds));
    const key = `${rent}:${funds}`;
    if (!costs.has(key)) costs.set(key, { ...flat, rent, funds });
  }
  return [...costs.values()];
}

export function CostComparison({ flats, german: de }: { flats: Flat[]; german: boolean }) {
  const [index, setIndex] = useState(0);
  const { money, district, size } = format(de);
  const sorted = distinctCosts(flats).sort((a, b) => a.rent - b.rent);
  const pairs = sorted.slice(1).map((flat, i) => [sorted[i], flat])
    .sort(([a, b], [c, d]) => (b.rent - a.rent) - (d.rent - c.rent));
  const pair = pairs[index] ?? pairs[0];
  const heading = de ? 'Miete und Finanzierungsbeitrag' : 'Rent and upfront costs';
  if (!pair) return <>
    <h2>{heading}</h2>
    <p>{de ? 'Fehlt der Finanzierungsbeitrag im Inserat, frag beim Bauträger nach. Eine fehlende Angabe bedeutet nicht, dass die Wohnung beitragsfrei ist.'
      : 'Look for “Finanzierungsbeitrag” in the listing. If the amount is missing, ask the provider how much you’ll need upfront.'}</p>
  </>;

  const rentGap = money(pair[1].rent - pair[0].rent);
  const fundsGap = money(Math.abs(pair[1].funds - pair[0].funds));
  return (
    <div className="cost-pair">
      <div>
        <h2>{de ? 'Zwei Wohnungen im Vergleich' : 'Compare two co-ops'}</h2>
        <p aria-live="polite" aria-atomic="true">{de
          ? <>Bei der Monatsmiete liegen diese Wohnungen <strong>{rentGap}</strong> auseinander, beim Finanzierungsbeitrag <strong>{fundsGap}</strong>.</>
          : <>The monthly rents differ by <strong>{rentGap}</strong>. The upfront contributions differ by <strong>{fundsGap}</strong>.</>}</p>
        {pairs.length > 1 && <button type="button" onClick={() => setIndex((index + 1) % pairs.length)}>
          {de ? 'Nächster Vergleich' : 'Compare another pair'} <span aria-hidden="true">→</span>
        </button>}
      </div>
      <table>
        <caption className="sr-only">{heading}</caption>
        <thead><tr>
          <th scope="col">{de ? 'Bauträgerangebot' : 'Provider listing'}</th>
          <th scope="col">{de ? 'Miete/Monat' : 'Rent/month'}</th>
          <th scope="col">{de ? 'Beitrag' : 'Upfront'}</th>
        </tr></thead>
        <tbody>{pair.map(flat => <tr key={flat.id}>
          <th scope="row">
            <a href={'/dashboard/listings/' + flat.id}>{district(flat.postcode)} <span aria-hidden="true">↗</span>
              <small>{size(flat)}</small>
            </a>
          </th>
          <td>{money(flat.rent)}</td><td>{money(flat.funds)}</td>
        </tr>)}</tbody>
      </table>
    </div>
  );
}
