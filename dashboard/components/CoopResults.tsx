'use client';

import { memo, useCallback, useMemo, useState } from 'react';
import { FEATURE_OPTIONS } from '@/lib/coop-rent';
import { AerialView } from './AerialView';
import { CoopDistricts } from './CoopDistricts';
import { districtName } from './useDistrictPaths';
import { TransitCredit, TransitDistances } from './TransitDistances';
import { CoopNeighbourhood, PlaceCredit } from './Neighbourhood';
import type { Coordinates, Places, Transit } from '@/lib/types';
import type { CoopSort } from '@/lib/coop-sort';
import { ListingPhoto, usePhotographedListings } from './ListingPhoto';

export interface CoopRow {
  transit: Transit | null;
  places: Places | null;
  url: string;
  title: string | null;
  address: string | null;
  bezirk: string | null;
  rooms: number | null;
  area_m2: number | null;
  price_total: number | null;
  image_url: string | null;
  providerArtwork?: boolean;
  entrance?: Coordinates | null;
  own_funds?: number | null;
  bautraeger?: string | null;
  builder_url?: string | null;
  special_features?: string[];
  posted?: string | null;
}

const euros = new Intl.NumberFormat('en-GB', { maximumFractionDigits: 0 });
const area = new Intl.NumberFormat('en-GB', { maximumFractionDigits: 1 });
const features = new Map<string, string>(FEATURE_OPTIONS.map(({ value, label }) => [value, label]));

// Keep repeated filters and legacy bookmarks intact when changing just one control.
function changeSearch(key: 'sort' | 'bezirk', value: string) {
  const url = new URL(window.location.href);
  if (value) url.searchParams.set(key, value);
  else url.searchParams.delete(key);
  window.location.assign(url);
}

const Offer = memo(function Offer({ row, transfers, priority, highlight, onPhotoError }: {
  row: CoopRow & { image_url: string };
  transfers: boolean;
  priority: boolean;
  highlight: (district: string) => void;
  onPhotoError: (src: string) => void;
}) {
  const [unavailable, setUnavailable] = useState(false);
  const onAerialError = useCallback(() => setUnavailable(true), []);
  const prefix = transfers ? 'private' : 'coop';
  const address = row.address?.replace(/,?\s+1\d{3}\s+Wien$/i, '');
  const title = transfers ? row.title || address : address || row.title;
  const rooms = row.rooms == null ? null : Math.round(row.rooms);
  const aerial = row.providerArtwork && !unavailable && row.entrance;
  const district = row.bezirk ?? '';
  return (
    <li className="coop-row" data-testid={prefix + '-item'}
      onMouseEnter={() => highlight(district)} onMouseLeave={() => highlight('')}
      onFocus={() => highlight(district)} onBlur={() => highlight('')}>
      <a className="coop-offer" href={row.builder_url || row.url} target="_blank" rel="noopener noreferrer">
        {aerial ? (
          <div className="coop-photo coop-aerial">
            <AerialView entrance={aerial} thumbnail onError={onAerialError} />
            <span>Aerial view · Stadt Wien</span>
          </div>
        ) : !row.providerArtwork && (
          <div className="coop-photo">
            <ListingPhoto src={row.image_url} testId="coop-thumb" loading={priority ? 'eager' : 'lazy'} onPhotoError={onPhotoError} />
          </div>
        )}
        <div className="coop-location">
          {district && <span><span data-testid={prefix + '-district'}>{district}</span> {districtName(district)}</span>}
          {row.posted && <span>{row.posted}</span>}
        </div>
        <div className="coop-price">
          <div data-testid={prefix + '-rent'}>
            {row.price_total != null ? <><strong>€{euros.format(row.price_total)}</strong> / month</> : 'Rent on request'}
          </div>
          {row.own_funds != null && <span data-testid="coop-capital">€{euros.format(row.own_funds)} upfront</span>}
        </div>
        <div className="coop-facts" data-testid={prefix + '-specs'}>
          <h2 data-testid={transfers ? 'private-title' : 'coop-address'}>{title || 'Co-op flat'}</h2>
          <div className="coop-meta">
            {rooms != null && <span data-testid={prefix + '-rooms'}>{rooms} {rooms === 1 ? 'room' : 'rooms'}</span>}
            {row.area_m2 != null && <span data-testid={prefix + '-area'}>{area.format(row.area_m2)} m²</span>}
            {!!row.special_features?.length && <span data-testid="coop-features">{row.special_features.map(f => features.get(f) ?? f).join(' · ')}</span>}
          </div>
        </div>
        <div className="coop-transit"><TransitDistances transit={row.transit} /></div>
        <div className="coop-source">
          <span data-testid="coop-dev">{transfers ? 'Willhaben' : row.bautraeger || 'MyGEWO'}</span>
          <span>{transfers ? 'View ad' : 'View offer'}
            <svg aria-hidden="true" width="17" height="17" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.7">
              <path d="M4 16 16 4M5 4h11v11" />
            </svg>
          </span>
        </div>
      </a>
      <CoopNeighbourhood places={row.places} transit={row.transit} />
    </li>
  );
});

export function CoopResults({ rows, districtCounts, transfers = false, dbUp, sort, district }: {
  rows: CoopRow[];
  districtCounts: Record<string, number>;
  transfers?: boolean;
  dbUp: boolean;
  sort: CoopSort;
  district: string;
}) {
  const { listings, onPhotoError } = usePhotographedListings(rows);
  const [highlighted, highlight] = useState('');
  const [mapOpen, setMapOpen] = useState(false);
  const counts = useMemo(() => {
    if (rows.length === listings.length) return districtCounts;
    // A publisher image can fail after hydration. Only remove those offers
    // from the totals, leaving unseen matches beyond the first page intact.
    const visible = new Set<CoopRow>(listings);
    const result = { ...districtCounts };
    for (const row of rows) {
      const id = row.bezirk;
      if (!id || visible.has(row) || !result[id]) continue;
      if (--result[id] === 0) delete result[id];
    }
    return result;
  }, [districtCounts, rows, listings]);
  const prefix = transfers ? 'private' : 'coop';
  const count = Object.values(counts).reduce((sum, n) => sum + n, 0);
  const reset = transfers ? '/coop/private' : '/coop';

  if (!dbUp) return <p role="alert" className="coop-empty" data-testid={prefix + '-db-error'}>
    We couldn’t load co-op flats. <a href="">Try again</a>
  </p>;

  return (
    <div className="coop-results" data-map-open={mapOpen}>
      <div className="coop-summary">
        <p data-testid={prefix + '-count'} role="status">
          {count} {count === 1 ? 'match' : 'matches'}
          {count > listings.length && <span> · showing {listings.length}</span>}
        </p>
        <button type="button" className="coop-map-toggle" aria-expanded={mapOpen} aria-controls="coop-atlas"
          onClick={() => setMapOpen(!mapOpen)}>
          <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
            <path d="m2 5 7-3 6 3 7-3v17l-7 3-6-3-7 3ZM9 2v17M15 5v17" />
          </svg>
          {mapOpen ? 'Hide map' : 'Map'}
        </button>
        <label className="coop-sort">
          <select aria-label="Sort results" value={sort} onChange={event => changeSearch('sort', event.target.value)}>
            <option value="newest">Newest first</option>
            <option value="rent">Lowest rent</option>
            {!transfers && <option value="capital">Lowest upfront</option>}
            <option value="size">Largest first</option>
          </select>
        </label>
      </div>
      <CoopDistricts counts={counts} district={district} highlighted={highlighted}
        choose={id => changeSearch('bezirk', id)} />
      <div className="coop-listings">
        {!listings.length && (
          <div className="coop-empty" data-testid={prefix + '-empty'}>
            <h2>{transfers ? 'No private transfers found' : 'No matching co-op flats'}</h2>
            <p>Try a different district or <a href={reset}>clear your filters</a>.</p>
          </div>
        )}
        <ul className="coop-list" data-testid={prefix + '-list'}>
          {listings.map((row, i) => (
            <Offer key={row.url} row={row} transfers={transfers} priority={i < 2} onPhotoError={onPhotoError} highlight={highlight} />
          ))}
        </ul>
        <div className="coop-credits">
          {listings.some(row => row.transit) && <><TransitCredit /><PlaceCredit /></>}
          {listings.some(row => row.entrance) && <a href="https://www.wien.gv.at/stadtplanung/orthofoto-stadtplansuche"
            target="_blank" rel="noopener noreferrer">Aerial views · Stadt Wien</a>}
        </div>
      </div>
    </div>
  );
}
