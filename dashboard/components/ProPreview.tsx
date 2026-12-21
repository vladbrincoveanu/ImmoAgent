'use client';

import { useState } from 'react';
import { districts } from '@/lib/district-names';
import { useDistrictPaths } from './useDistrictPaths';

type Flat = { postcode: string; rent: number; funds: number; rooms: number; area: number; id: string; provider?: string };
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
  const [ask, setAsk] = useState(true);
  const { money, district, size } = format(de);
  const home = flat ?? sample;
  const { postcode, rent, funds } = home;
  const paths = useDistrictPaths(postcode);
  return (
    <div className="pro-example" aria-label={de ? 'Pro-Beispiele' : 'Pro examples'} role="group">
      <div className="example-modes">
        <button type="button" aria-pressed={ask} onClick={() => setAsk(true)}>
          <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round" aria-hidden="true">
            <path d="M4 4h16v13H9l-5 4zM8 9h8m-8 4h5"/>
          </svg>
          {de ? 'MCP fragen' : 'Ask via MCP'}
        </button>
        <button type="button" aria-pressed={!ask} onClick={() => setAsk(false)}>
          <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
            <path d="M5 10a7 7 0 0 1 14 0c0 5 2 5 2 7H3c0-2 2-2 2-7ZM10 21h4" />
          </svg>
          {de ? 'Suchauftrag' : 'Co-op alert'}
        </button>
      </div>
      <div className="example-foot">
        <span>{ask ? (de ? 'Beispielfrage zum Kauf' : 'Example buyer prompt') : flat ? (de ? 'Beispiel mit Inserat' : 'Listing example') : (de ? 'Fiktives Beispiel' : 'Illustrative example')}</span>
        {!ask && flat && <a href={'/dashboard/listings/' + flat.id}>{de ? 'Zur Wohnung' : 'View this flat'} <span aria-hidden="true">↗</span></a>}
      </div>
      <div className="example-body" aria-live="polite">
        {ask ? <>
          <p>{de ? '„Welche Wohnungen in 1020 mit mindestens zwei Zimmern kosten inklusive Pflichtstellplatz höchstens 400.000 €?“'
            : '“Find apartments for sale in 1020 with at least two rooms for up to €400,000 including required parking.”'}</p>
          <span>{de ? '„Zeig mir die Links und markiere vermietete Wohnungen. Welche Preise sind gesunken?“'
            : '“Show the links and flag tenancies. Which asking prices have dropped?”'}</span>
        </> : <>
          <div className="example-district">
            <div>
              <p>{postcode} {district(postcode)}</p>
              <span>{size(home)}{flat?.provider && ' · ' + flat.provider}</span>
            </div>
            {!!paths?.length && <svg viewBox="-8 -8 1016 794" aria-hidden="true">
              {paths.map(({ id, d }) => <path key={id} d={d} stroke="var(--p-card)" strokeWidth="7"
                fill={id === postcode ? 'var(--p-action)' : 'var(--rule)'} />)}
            </svg>}
          </div>
          <dl>
            <div><dt>{de ? 'Miete' : 'Monthly rent'}</dt><dd>{money(rent)}<small>{de ? '/Monat' : '/month'}</small></dd></div>
            <div><dt>{de ? 'Finanzierungsbeitrag' : 'Upfront contribution'}</dt><dd>{money(funds)}</dd></div>
          </dl>
        </>}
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
  if (!pair) return <div className="cost-pair">
    <div>
      <h2>{de ? 'Miete und Einzugskosten' : 'What does a co-op cost?'}</h2>
      <p>{de ? 'Vergleiche bei Genossenschaftswohnungen die Monatsmiete und den Betrag, den du beim Einzug brauchst. Fehlt eine Angabe, frag beim Bauträger nach.'
        : 'Check both the monthly rent and how much you need at move-in. If the listing leaves out a cost, ask the provider.'}</p>
    </div>
    <dl className="cost-guide">
      <div><dt>Monatsmiete</dt><dd>{de ? 'Die laufende Miete' : 'Rent you pay each month'}</dd></div>
      <div><dt>Finanzierungsbeitrag</dt><dd>{de ? 'Einmaliger Beitrag an den Bauträger' : 'Upfront contribution to the provider'}</dd></div>
      <div><dt>Ablöse</dt><dd>{de ? 'Etwa für eine Küche vom Vormieter' : 'Payment to a previous tenant, for example for a fitted kitchen'}</dd></div>
    </dl>
  </div>;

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
            <a href={'/dashboard/listings/' + flat.id}>{flat.postcode} {district(flat.postcode)}&nbsp;<span aria-hidden="true">↗</span>
              <small>{size(flat)}{flat.provider && ' · ' + flat.provider}</small>
            </a>
          </th>
          <td>{money(flat.rent)}</td><td>{money(flat.funds)}</td>
        </tr>)}</tbody>
      </table>
    </div>
  );
}
