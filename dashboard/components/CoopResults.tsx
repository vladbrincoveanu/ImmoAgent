'use client';

import { memo, useCallback, useState } from 'react';
import { FEATURE_OPTIONS } from '@/lib/coop-rent';
import { ListingMark, MarkOffer, useRecordListing } from './AccountStatus';
import { AerialView } from './AerialView';
import { AskMuse } from './AskMuse';
import { sourceLink } from '@/lib/listing-link';
import { CoopDistricts } from './CoopDistricts';
import { districtName } from './useDistrictPaths';
import { TransitCredit, TransitDistances } from './TransitDistances';
import { CoopNeighbourhood, PlaceCredit } from './Neighbourhood';
import { locationLabel } from '@/lib/location-label';
import type { CoordinateSource, Coordinates, Places, Transit } from '@/lib/types';
import type { CoopSort } from '@/lib/coop-sort';
import { ListingPhoto, useListingPhotos } from './ListingPhoto';

export interface CoopRow {
  id: string;
  transit: Transit | null;
  places: Places | null;
  url: string;
  mapHref?: string;
  coordinateSource?: CoordinateSource;
  title: string | null;
  address: string | null;
  bezirk: string | null;
  rooms: number | null;
  area_m2: number | null;
  price_total: number | null;
  image_url: string | null;
  entrance?: Coordinates | null;
  own_funds?: number | null;
  estimatedFunds?: string | null;
  originalFunds?: string | null;
  comparableFunds?: import('@/lib/contribution').ComparableLabel | null;
  extraCosts?: string | null;
  /** Set when the search has a cash limit. */
  moveIn?: { stated: number; missing: string[] };
  checked?: string | null;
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
  row: CoopRow;
  transfers: boolean;
  priority: boolean;
  highlight: (district: string) => void;
  onPhotoError: (src: string) => void;
}) {
  const record = useRecordListing();
  const [unavailable, setUnavailable] = useState(false);
  const onAerialError = useCallback(() => setUnavailable(true), []);
  const prefix = transfers ? 'private' : 'coop';
  const address = row.address?.replace(/,?\s+1\d{3}\s+Wien$/i, '');
  const title = transfers ? row.title || address : address || row.title;
  const rooms = row.rooms == null ? null : Math.round(row.rooms);
  const aerial = !unavailable && row.entrance;
  const district = row.bezirk ?? '';
  const source = transfers ? sourceLink(row.url) : row.builder_url;
  return (
    <li className="coop-row" data-testid={prefix + '-item'}
      onMouseEnter={() => highlight(district)} onMouseLeave={() => highlight('')}
      onFocus={() => highlight(district)} onBlur={() => highlight('')}>
      <a className="coop-offer" onClick={() => record(row.id, 'viewed')}
        onAuxClick={event => { if (event.button === 1) record(row.id, 'viewed'); }} data-provider href={row.builder_url || row.url} target="_blank" rel="noopener noreferrer">
        {aerial ? (
          <div className="coop-photo coop-aerial">
            <AerialView entrance={aerial} thumbnail onError={onAerialError} />
            <span>Aerial view · Stadt Wien</span>
          </div>
        ) : row.image_url && (
          <div className="coop-photo">
            <ListingPhoto src={row.image_url} testId="coop-thumb" loading={priority ? 'eager' : 'lazy'} onPhotoError={onPhotoError} />
          </div>
        )}
        <div className="coop-location">
          {district && <span><span data-testid={prefix + '-district'}>{district}</span> {districtName(district)}</span>}
          {row.checked ? <span>Checked {row.checked}</span> : row.posted && <span>{row.posted}</span>}
          <ListingMark id={row.id} />
        </div>
        <div className="coop-price">
          <div data-testid={prefix + '-rent'}>
            {row.price_total != null ? <><strong>€{euros.format(row.price_total)}</strong> / month</> : 'Rent on request'}
          </div>
          {row.own_funds != null ? <span data-testid="coop-capital">€{euros.format(row.own_funds)} upfront</span>
            : row.estimatedFunds ? <span data-testid="coop-capital-estimate">{row.estimatedFunds} upfront</span>
            : row.originalFunds ? <span>{row.originalFunds}</span>
            : row.comparableFunds && <span className="coop-comparable">
              {row.comparableFunds.amount} upfront<br />{row.comparableFunds.basis}
            </span>}
          {row.extraCosts && <span>{row.extraCosts}</span>}
          {row.moveIn && <span className="coop-move-in" data-testid="coop-move-in">
            {row.moveIn.missing.length ? <>At least €{euros.format(row.moveIn.stated)}<br />Ask about {row.moveIn.missing.join(' and ')}</>
              : <>€{euros.format(row.moveIn.stated)} to move in</>}
          </span>}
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
          <span data-testid="coop-dev">{transfers ? 'Willhaben' : row.bautraeger || 'Co-op'}</span>
          <span>{transfers ? 'View ad' : row.builder_url ? 'Visit provider' : 'View details'}
            <svg aria-hidden="true" width="17" height="17" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.7">
              <path d="M4 16 16 4M5 4h11v11" />
            </svg>
          </span>
        </div>
      </a>
      <div className="flex flex-wrap items-center justify-between gap-x-3 text-sm">
        {row.mapHref && row.coordinateSource && (
          <p className="flex items-center gap-2 text-neutral-600">
            <a className="inline-flex items-center min-h-10 underline underline-offset-4 font-medium" href={row.mapHref}>Show on map</a>
            · {locationLabel[row.coordinateSource]}
          </p>
        )}
        {source && <AskMuse source={source} kind={transfers ? 'transfer' : 'coop'}
          coopPath={transfers ? undefined : row.url} district={row.bezirk} rooms={row.rooms} area={row.area_m2} price={row.price_total} />}
      </div>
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
  const { listings, onPhotoError } = useListingPhotos(rows);
  const [highlighted, highlight] = useState('');
  const [mapOpen, setMapOpen] = useState(false);
  const prefix = transfers ? 'private' : 'coop';
  const count = Object.values(districtCounts).reduce((sum, n) => sum + n, 0);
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
      <CoopDistricts counts={districtCounts} district={district} highlighted={highlighted}
        choose={id => changeSearch('bezirk', id)} />
      <div className="coop-listings">
        <MarkOffer />
        {listings.some(row => row.moveIn) && <p className="coop-cash-note">
          We add up the contribution, deposit and Ablöse that each ad states. Many ads leave some out, so ask about those before you apply. The first month’s rent is extra.
        </p>}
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
