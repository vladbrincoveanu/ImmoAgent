'use client';

import { useState } from 'react';
import { useOfferTracking } from '@/components/useOfferTracking';
import { directory, euros, quantity, rentalPath, type Rental, type Language } from '@/lib/coop-directory';
import { monthlyEuro } from '@/lib/site';
import styles from './directory.module.css';

export function AlertLink({ href, language }: { href: string; language: Language }) {
  const { price, onClick } = useOfferTracking('explore');
  if (language === 'en') return <a href={href} onClick={onClick}>See Pro · <span ref={price}>€{monthlyEuro} a month</span> ↗</a>;
  return <a href={href} onClick={onClick}>Pro ansehen · <span ref={price}>{monthlyEuro} € pro Monat</span> ↗</a>;
}

function budget(homes: Rental[], rent: string, funds: string, rooms = '') {
  const candidates = homes.filter(h => (!rent || h.rent <= Number(rent)) && (!rooms || h.rooms >= Number(rooms)));
  const results = candidates.filter(h => !funds || (h.funds !== null && h.funds <= Number(funds)));
  const missing = candidates.filter(h => h.funds === null).length;
  const over = funds ? candidates.length - results.length - missing : 0;
  return { results, missing, over, withinRent: candidates.length };
}

const exampleRent = '900', exampleFunds = '10000';

export function RentalResults({ homes, fixed, language, district }: {
  homes: Rental[]; fixed: boolean; language: Language; district?: boolean;
}) {
  const de = language === 'de';
  const placeholder = de ? 'Beliebig' : 'Any';
  const [rent, setRent] = useState('');
  const [funds, setFunds] = useState('');
  const [rooms, setRooms] = useState('');
  const [order, setOrder] = useState('rent');
  const { results, missing, over } = budget(homes, rent, funds, rooms);
  const example = de && !fixed && budget(homes, exampleRent, exampleFunds);
  if (order === 'funds') results.sort((a, b) => (a.funds ?? Infinity) - (b.funds ?? Infinity) || a.rent - b.rent);
  if (order === 'area') results.sort((a, b) => b.area - a.area);

  return <>
    {example && <div className={styles.example}>
      <div>
        <strong>Bis 900 € Miete und 10.000 € Eigenmittel</strong>
        <p>Im Budget {example.results.length === 1 ? 'liegt' : 'liegen'} <strong>{example.results.length} von {homes.length} {homes.length === 1 ? 'Angebot' : 'Angeboten'}</strong>.</p>
        <p>{example.withinRent} bis 900 € Miete · davon {example.over} über dem Eigenmittellimit und {example.missing} ohne genauen Beitrag</p>
      </div>
      {example.withinRent > 0 ? <button type="button" onClick={() => {
        setRent(exampleRent);
        setFunds(example.results.length ? exampleFunds : '');
        setRooms('');
      }}>{example.results.length ? 'Beispiel anwenden' : 'Nur nach Miete filtern'}</button>
        : district && <a href={directory.de}>Alle Bezirke vergleichen</a>}
    </div>}
    {!fixed && !de && <p id="rooms-guide">Room counts include living rooms. A listing for <span lang="de-AT">2 Zimmer</span> can mean one living room and one bedroom.</p>}
    {!fixed && <div className={styles.filters} role="search" aria-label={de ? 'Wohnungen filtern' : 'Filter flats'}>
      <label>{de ? 'Miete bis (€)' : 'Max monthly rent (€)'}
        <input type="number" inputMode="decimal" min="0" step="any" value={rent} placeholder={placeholder}
          onChange={e => setRent(e.target.value)} />
      </label>
      <label>{de ? 'Eigenmittel bis (€)' : 'Max contribution (€)'}
        <input type="number" inputMode="decimal" min="0" step="any" value={funds} placeholder={placeholder}
          onChange={e => setFunds(e.target.value)} />
      </label>
      <label>{de ? 'Zimmer ab' : 'Min rooms'}
        <input type="number" inputMode="decimal" min="0" step="0.5" value={rooms} placeholder={placeholder}
          aria-describedby={de ? undefined : 'rooms-guide'} onChange={e => setRooms(e.target.value)} />
      </label>
      <label>{de ? 'Sortieren nach' : 'Sort by'}
        <select value={order} onChange={e => setOrder(e.target.value)}>
          <option value="rent">{de ? 'Miete ↑' : 'Rent ↑'}</option>
          <option value="funds">{de ? 'Eigenmittel ↑' : 'Contribution ↑'}</option>
          <option value="area">{de ? 'Fläche ↓' : 'Floor area ↓'}</option>
        </select>
      </label>
      <button type="button" onClick={() => { setRent(''); setFunds(''); setRooms(''); setOrder('rent'); }}>{de ? 'Zurücksetzen' : 'Reset'}</button>
    </div>}
    <div className={styles.count}>
      <div role="status">
        <strong>{results.length} {de ? 'Treffer' : results.length === 1 ? 'match' : 'matches'}</strong>
        {funds && <span>{de ? ` · ${over} über dem Eigenmittellimit · ${missing} ohne genauen Betrag`
          : ` · ${over} over the contribution limit · ${missing} without an exact amount`}</span>}
      </div>
      {de && <span>Details auf Englisch</span>}
    </div>
    {!results.length && <p>{de ? 'Kein Angebot passt zu allen Angaben. Versuche es mit einer anderen Obergrenze.'
      : 'No listing matches all your filters. Try changing one limit.'}</p>}
    <ul className={styles.results}>
      {results.map(h => <li key={h.id}>
        <a href={rentalPath(h)}>
          <div className={styles.facts}>
            <strong>{h.street || h.provider} <span>· {h.postcode} {de ? 'Wien' : 'Vienna'}</span></strong>
            <span>{quantity(h.rooms, language)} {de ? 'Zimmer' : h.rooms === 1 ? 'room' : 'rooms'} · {quantity(h.area, language)} m²{h.street && ' · ' + h.provider}</span>
            {h.checked && <span>{de ? 'Geprüft am' : 'Checked'} {h.checked}</span>}
          </div>
          <div><span>{de ? 'Miete pro Monat' : 'Monthly rent'}</span><strong>{euros(h.rent, language)}</strong></div>
          <div><span>{de ? 'Eigenmittel' : 'Upfront contribution'}</span>
            <strong>{h.funds === null ? h.estimatedFunds ?? h.originalFunds ?? h.comparableFunds?.amount ?? (de ? 'Keine Angabe' : 'Not stated') : euros(h.funds, language)}</strong>
            {h.comparableFunds && <span className={styles.basis}>{h.comparableFunds.basis}</span>}
            {h.extraCosts && <span className={styles.basis}>{h.extraCosts}</span>}</div>
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor"
            strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M4 12h16m-7-7 7 7-7 7" />
          </svg>
        </a>
      </li>)}
    </ul>
  </>;
}
