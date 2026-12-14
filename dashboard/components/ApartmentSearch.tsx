'use client';

import { useState } from 'react';
import { RENT_BUCKETS } from '@/lib/coop-rent';

import { districts } from '@/lib/district-names';

const prices = [150000, 200000, 250000, 300000, 350000, 400000, 450000, 500000, 600000, 750000, 1000000, 1500000];

export function ApartmentSearch({ german: de = false }: { german?: boolean }) {
  const [renting, setRenting] = useState(de);

  return (
    <form className="apartment-search" role="search" aria-label={de ? 'Wohnungen' : 'Apartments'}
      action={renting ? '/coop' : '/dashboard'} method="get">
      <label>
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <path d="M3 10 12 3l9 7v11h-7v-7h-4v7H3Z" />
        </svg>
        <span>{de ? 'Wohnungssuche' : 'Looking to'}</span>
        <select value={renting ? 'rent' : 'buy'} onChange={event => setRenting(event.target.value === 'rent')}>
          <option value="buy">{de ? 'Kaufen' : 'Buy'}</option>
          <option value="rent">{de ? 'Genossenschaft mieten' : 'Rent a co-op'}</option>
        </select>
      </label>
      <label>
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <path d="M20 10c0 5-8 12-8 12S4 15 4 10a8 8 0 0 1 16 0Z" /><circle cx="12" cy="10" r="2.75" />
        </svg>
        <span>{de ? 'Bezirk' : 'District'}</span>
        <select name={renting ? 'bezirk' : 'district'} defaultValue="">
          <option value="">{de ? 'Alle Bezirke' : 'All districts'}</option>
          {districts.map((name, i) => <option key={name} value={1010 + i * 10}>{i + 1}. {name}</option>)}
        </select>
      </label>
      <label>
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <path d="M20 5a8 9 0 1 0 0 14M3 10h13M3 14h12" />
        </svg>
        {renting ? (
          <>
            <span>{de ? 'Monatsmiete' : 'Monthly rent'}</span>
            <select key="rent" name="rent" defaultValue="">
              <option value="">{de ? 'Alle Mieten' : 'Any rent'}</option>
              {RENT_BUCKETS.map(({ value, label }) => <option key={value} value={value}>{de ? label.replace('up to', 'bis').replace('1,000', '1.000') : label}</option>)}
            </select>
          </>
        ) : (
          <>
            <span>{de ? 'Kaufpreis bis' : 'Max price'}</span>
            <select key="price" name="max_price" defaultValue="">
              <option value="">{de ? 'Alle Preise' : 'Any price'}</option>
              {prices.map(price => <option key={price} value={price}>{de ? price.toLocaleString('de-AT') + ' €' : '€' + price.toLocaleString('en-GB')}</option>)}
            </select>
          </>
        )}
      </label>
      <button type="submit" className="btn btn--primary">
        <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="10.5" cy="10.5" r="7.5" /><path d="m16 16 5 5" /></svg>
        {de ? 'Suchen' : 'Search listings'}
      </button>
    </form>
  );
}
