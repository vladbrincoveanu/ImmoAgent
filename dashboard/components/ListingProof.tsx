'use client';

import dynamic from 'next/dynamic';
import { useState } from 'react';
import { defaultLtv, financing, financingQuery } from '@/lib/financing';
import type { SaleExample } from '@/lib/landing-sale';
import { priceCuts } from '@/lib/price-cut-paths';
import { Arrow } from './Arrow';
import { ListingPhoto } from './ListingPhoto';

const ListingDetail = dynamic(() => import('./ListingDetail').then(module => module.ListingDetail), {
  loading: () => <span role="status">Loading listing…</span>,
});

export function ListingProof({ sale, german: de }: { sale: SaleExample; german: boolean }) {
  const [down, setDown] = useState(100 - defaultLtv);
  const [open, setOpen] = useState(false);
  const [photo, setPhoto] = useState(sale.photo);
  const lang = de ? 'de-DE' : 'en-GB';
  const date = new Intl.DateTimeFormat(lang, {
    timeZone: 'Europe/Vienna', day: 'numeric', month: 'short', year: 'numeric',
  });
  const money = (n: number) => n.toLocaleString(lang, {
    style: 'currency', currency: 'EUR', minimumFractionDigits: 0, maximumFractionDigits: 2,
  });
  const { price, previous, current, packagePrice, possession } = sale;
  const renovation = /^(sanierungs|renovierungs)bedürftig$/i.test(sale.condition);
  const delta = previous?.price != null ? price - previous.price : 0;
  const change = money(Math.abs(delta));
  const plan = packagePrice ? financing(packagePrice, 100 - down, undefined, undefined, sale.costs) : undefined;
  const query = financingQuery(plan);
  const buyer = new URLSearchParams(query);
  buyer.set('listing', sale.id);

  function observation(ask: typeof current, latest: boolean) {
    return <div>
      <dt>{ask.at ? <time dateTime={new Date(ask.at).toISOString()}>{date.format(ask.at)}</time>
        : latest ? (de ? 'Aktuell' : 'Current ask') : (de ? 'Zuvor' : 'Previous ask')}</dt>
      <dd>{ask.price == null ? (de ? 'Auf Anfrage' : 'On request') : money(ask.price)}</dd>
    </div>;
  }

  return <section id="example" className="wrap listing-proof" aria-labelledby="sale-heading">
    <div className="sale-record">
      <h2 id="sale-heading">{delta < 0
        ? (de ? <><strong>{change}</strong> günstiger in {sale.district}</> : <>A <strong>{change}</strong> price cut in {sale.district}</>)
        : delta > 0
          ? (de ? <>{change} teurer in {sale.district}</> : <>A {change} price rise in {sale.district}</>)
          : (de ? 'Was kostet diese Wohnung?' : 'What does this flat cost?')}</h2>
      <div className="sale-source">
        {de ? 'Preisverlauf laut' : 'Asking price history from'}{' '}
        <a href={sale.url} target="_blank" rel="noopener noreferrer" data-provider>{sale.source} <Arrow external /></a>
      </div>
      <div className="sale-history">
        <dl aria-label={de ? 'Beobachtete Angebotspreise' : 'Recorded asking prices'}>
          {previous && observation(previous, false)}
          {observation(current, true)}
        </dl>
        {!previous && <p>{de ? 'Keine Preisänderung erfasst' : 'No price changes recorded'}</p>}
        <a className="sale-adjust" href={de ? priceCuts.de : priceCuts.en}>
          {de ? 'Preissenkungen der letzten zwei Wochen' : 'See price cuts from the past two weeks'} <Arrow />
        </a>
      </div>
    </div>
    <div className="sale-home">
      {photo && <figure>
        <ListingPhoto src={photo} className="sale-photo" onPhotoError={() => setPhoto('')}
          alt={(de ? 'Inserat für ' : 'Listing for ') + sale.label} />
        <figcaption>{de ? 'Bild aus dem Inserat. Die Einrichtung kann ein Vorschlag sein.'
          : 'Advertiser’s image. Furnishings may be digitally staged.'}</figcaption>
      </figure>}
      <div className="sale-details">
        <div>
          <a className="sale-address" href={'/dashboard/listings/' + sale.id + query}>{sale.label} <Arrow /></a>
          <p>{sale.rooms.toLocaleString(lang)} {de ? 'Zimmer' : sale.rooms === 1 ? 'room' : 'rooms'} ·{' '}
            {sale.area.toLocaleString(lang)} m² · {money(Math.round(price / sale.area))}/m²
            {renovation ? <> · <strong>{de ? 'Sanierungsbedürftig' : 'Needs renovation'}</strong></>
              : sale.condition && <> · <span lang="de">{sale.condition}</span></>}</p>
        </div>
        <div>
          <p className="sale-check">
            {possession === 'fixed_term_tenancy' ? (de ? 'Laut Inserat befristet vermietet.' : 'The ad mentions a fixed-term tenancy.')
              : possession === 'open_ended_tenancy' ? (de ? 'Laut Inserat unbefristet vermietet.' : 'The ad mentions an open-ended tenancy.')
              : possession === 'tenancy' ? (de ? 'Laut Inserat vermietet.' : 'The ad mentions a tenant.')
              : possession === 'advertised_available' ? (de ? 'Laut Inserat verfügbar.' : 'The ad says the flat is available.')
              : (de ? 'Ob die Wohnung leer übergeben wird, ist offen.' : 'We couldn’t verify when the flat will be vacant.')}{' '}
            {sale.leased && (de ? 'Prüf den Baurechtszins. ' : 'Check the ground rent. ')}
            {de ? 'Lass dir Preis und Übergabetermin bestätigen.' : 'Confirm the full price and move-in date with the seller.'}
          </p>
          <button type="button" className="sale-open" aria-haspopup="dialog" onClick={() => setOpen(true)}>
            {de ? 'Zum Inserat (Englisch)' : 'Explore this listing'} <Arrow />
          </button>
          <p className="sale-more">{de ? 'Unter „Market“ kannst du den Preis pro m² mit anderen Angeboten im Bezirk vergleichen.'
            : 'Open Market in this listing to compare prices per m² with other homes in the district.'}</p>
        </div>
      </div>
    </div>
    <div className="sale-finance">
      <h3>{de ? 'Wie hoch wäre deine Kreditrate?' : 'What would you pay each month?'}</h3>
      {plan && packagePrice ? <>
        {sale.parking === 'required_extra' && sale.parkingPrice != null && <p>
          {de ? `Mit verpflichtendem Stellplatz für ${money(sale.parkingPrice)} beträgt der Kaufpreis ${money(packagePrice)}.`
            : `Required parking adds ${money(sale.parkingPrice)}, bringing the price to ${money(packagePrice)} before fees.`}
        </p>}
        <label>
          <span>{de ? 'Eigenmittel' : 'Down payment'}</span>
          <b>{down}% · {money(Math.round(plan.down_payment_eur))}</b>
          <input type="range" min="5" max="60" step="5" value={down}
            aria-valuetext={down + '%'} onChange={event => setDown(Number(event.target.value))} />
        </label>
        <dl aria-live="polite" aria-atomic="true">
          <div><dt>{de ? 'Monat inkl. Betriebskosten und Rücklage' : 'Monthly incl. building costs and reserve'}</dt>
            <dd>{money(Math.round(plan.monthly_total_eur))}</dd></div>
          <div><dt>{de ? 'Eigenmittel inkl. Gebühren' : 'Cash needed incl. fees'}</dt>
            <dd>{money(Math.round(plan.cash_needed_eur))}</dd></div>
        </dl>
        <p>{de
          ? `Beispiel mit ${plan.annual_rate_pct.toLocaleString(lang)} % Zinsen über ${plan.years} Jahre und ${money(plan.estimated_fees_eur)} Kaufnebenkosten. Fehlende Kosten geschätzt. Zinsannahme Oktober 2026.`
          : `Estimate at ${plan.annual_rate_pct}% interest for ${plan.years} years, with ${money(plan.estimated_fees_eur)} in upfront fees. Missing costs estimated. October 2026 rate assumption.`}</p>
      </> : <p>{de ? 'Der Gesamtpreis ist unklar. Frag nach den Zusatzkosten, bevor du den Kredit berechnest.'
        : 'The total price is unclear. Confirm required extras before estimating a loan.'}</p>}
      <a className="sale-adjust" href={'/buyer-check?' + buyer}>
        {plan ? (de ? 'Zinsen und Nebenkosten anpassen' : 'Adjust the rate and fees')
          : (de ? 'Zusatzkosten prüfen' : 'Check required extras')} <Arrow />
      </a>
    </div>
    {open && <ListingDetail id={sale.id} search={new URLSearchParams(query)} onClose={() => setOpen(false)} />}
  </section>;
}
