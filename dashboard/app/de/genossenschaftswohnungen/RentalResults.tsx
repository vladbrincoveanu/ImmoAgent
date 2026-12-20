'use client';

import { useState } from 'react';
import { useOfferTracking } from '@/components/useOfferTracking';
import { euros, quantity, rentalPath, type Rental } from '@/lib/coop-directory';
import { monthlyEuro } from '@/lib/site';
import styles from './directory.module.css';

export function AlertLink({ href }: { href: string }) {
  const { price, onClick } = useOfferTracking('explore');
  return <a href={href} onClick={onClick}>Pro ansehen · <span ref={price}>{monthlyEuro} € pro Monat</span> ↗</a>;
}

export function RentalResults({ homes, fixed }: { homes: Rental[]; fixed: boolean }) {
  const [rent, setRent] = useState('');
  const [funds, setFunds] = useState('');
  const [rooms, setRooms] = useState('');
  const [order, setOrder] = useState('rent');
  const results = homes.filter(h => (!rent || h.rent <= Number(rent))
    && (!funds || (h.funds !== null && h.funds <= Number(funds)))
    && (!rooms || h.rooms >= Number(rooms)));
  if (order === 'funds') results.sort((a, b) => (a.funds ?? Infinity) - (b.funds ?? Infinity) || a.rent - b.rent);
  if (order === 'area') results.sort((a, b) => b.area - a.area);

  return <>
    {!fixed && <div className={styles.filters} role="search" aria-label="Wohnungen filtern">
      <label>Miete bis (€)
        <input type="number" inputMode="decimal" min="0" step="any" value={rent} placeholder="Beliebig"
          onChange={e => setRent(e.target.value)} />
      </label>
      <label>Eigenmittel bis (€)
        <input type="number" inputMode="decimal" min="0" step="any" value={funds} placeholder="Beliebig"
          onChange={e => setFunds(e.target.value)} />
      </label>
      <label>Zimmer ab
        <input type="number" inputMode="decimal" min="0" step="0.5" value={rooms} placeholder="Beliebig"
          onChange={e => setRooms(e.target.value)} />
      </label>
      <label>Sortieren nach
        <select value={order} onChange={e => setOrder(e.target.value)}>
          <option value="rent">Miete ↑</option>
          <option value="funds">Eigenmittel ↑</option>
          <option value="area">Fläche ↓</option>
        </select>
      </label>
      <button type="button" onClick={() => { setRent(''); setFunds(''); setRooms(''); setOrder('rent'); }}>Zurücksetzen</button>
    </div>}
    <div className={styles.count}>
      <strong role="status">{results.length === 1 ? '1 Treffer' : results.length + ' Treffer'}</strong>
      <span>Details auf Englisch</span>
    </div>
    {!results.length && <p>Kein Angebot passt zu allen Angaben. Versuche es mit einer anderen Obergrenze.</p>}
    <ul className={styles.results}>
      {results.map(h => <li key={h.id}>
        <a href={rentalPath(h)}>
          <div className={styles.facts}>
            <strong>{h.street || h.provider} <span>· {h.postcode} Wien</span></strong>
            <span>{quantity(h.rooms)} Zimmer · {quantity(h.area)} m²{h.street && ' · ' + h.provider}</span>
          </div>
          <div><span>Miete pro Monat</span><strong>{euros(h.rent)}</strong></div>
          <div><span>Eigenmittel</span><strong>{h.funds === null ? h.estimatedFunds ?? 'Keine Angabe' : euros(h.funds)}</strong></div>
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor"
            strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M4 12h16m-7-7 7 7-7 7" />
          </svg>
        </a>
      </li>)}
    </ul>
  </>;
}
