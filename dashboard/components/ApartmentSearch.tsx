'use client';

import { useState } from 'react';
import { RENT_BUCKETS } from '@/lib/coop-rent';

const districts = [
  'Innere Stadt', 'Leopoldstadt', 'Landstraße', 'Wieden', 'Margareten', 'Mariahilf',
  'Neubau', 'Josefstadt', 'Alsergrund', 'Favoriten', 'Simmering', 'Meidling',
  'Hietzing', 'Penzing', 'Rudolfsheim-Fünfhaus', 'Ottakring', 'Hernals', 'Währing',
  'Döbling', 'Brigittenau', 'Floridsdorf', 'Donaustadt', 'Liesing',
];
const prices = [150000, 200000, 250000, 300000, 350000, 400000, 450000, 500000, 600000, 750000, 1000000, 1500000];

export function ApartmentSearch() {
  const [renting, setRenting] = useState(false);

  return (
    <form className="apartment-search" role="search" aria-label="Apartments"
      action={renting ? '/coop' : '/dashboard'} method="get">
      <label>
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <path d="M3 10 12 3l9 7v11h-7v-7h-4v7H3Z" />
        </svg>
        <span>Looking to</span>
        <select value={renting ? 'rent' : 'buy'} onChange={event => setRenting(event.target.value === 'rent')}>
          <option value="buy">Buy</option>
          <option value="rent">Rent a co-op</option>
        </select>
      </label>
      <label>
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <path d="M20 10c0 5-8 12-8 12S4 15 4 10a8 8 0 0 1 16 0Z" /><circle cx="12" cy="10" r="2.75" />
        </svg>
        <span>District</span>
        <select name={renting ? 'bezirk' : 'district'} defaultValue="">
          <option value="">All districts</option>
          {districts.map((name, i) => <option key={name} value={1010 + i * 10}>{i + 1}. {name}</option>)}
        </select>
      </label>
      <label>
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <path d="M20 5a8 9 0 1 0 0 14M3 10h13M3 14h12" />
        </svg>
        {renting ? (
          <>
            <span>Monthly rent</span>
            <select key="rent" name="rent" defaultValue="">
              <option value="">Any rent</option>
              {RENT_BUCKETS.map(({ value, label }) => <option key={value} value={value}>{label}</option>)}
            </select>
          </>
        ) : (
          <>
            <span>Max price</span>
            <select key="price" name="max_price" defaultValue="500000">
              {prices.map(price => <option key={price} value={price}>€{price.toLocaleString('en-GB')}</option>)}
            </select>
          </>
        )}
      </label>
      <button type="submit" className="btn btn--primary">
        <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="10.5" cy="10.5" r="7.5" /><path d="m16 16 5 5" /></svg>
        Search listings
      </button>
    </form>
  );
}
