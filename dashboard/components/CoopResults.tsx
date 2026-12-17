'use client';

import { TransitCredit, TransitDistances } from './TransitDistances';
import { CoopNeighbourhood, PlaceCredit } from './Neighbourhood';
import type { Places, Transit } from '@/lib/types';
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
  own_funds?: number | null;
  bautraeger?: string | null;
  builder_url?: string | null;
  special_features?: string[];
  posted?: string | null;
}

const euros = new Intl.NumberFormat('en-GB', { maximumFractionDigits: 0 });
const area = new Intl.NumberFormat('en-GB', { maximumFractionDigits: 1 });

export function CoopResults({ rows, total = rows.length, transfers = false, dbUp }: {
  rows: CoopRow[];
  total?: number;
  transfers?: boolean;
  dbUp: boolean;
}) {
  const { listings, onPhotoError } = usePhotographedListings(rows);
  const prefix = transfers ? 'private' : 'coop';
  const count = total - (rows.length - listings.length);
  if (!dbUp) return <p role="alert" className="coop-empty" data-testid={`${prefix}-db-error`}>
    We couldn’t load co-op flats. Please try again later.
  </p>;

  return (
    <>
      <div className="coop-summary">
        <p data-testid={`${prefix}-count`} aria-live="polite">
          {count} {count === 1 ? 'match' : 'matches'}
          {count > listings.length && ` · showing the ${listings.length} newest`}
        </p>
        <span>Newest first</span>
      </div>
      {!listings.length && (
        <div className="coop-empty" data-testid={`${prefix}-empty`}>
          <h2>{transfers ? 'No private transfers found' : 'No matching co-op flats'}</h2>
          <p>Try a different district or clear your filters.</p>
        </div>
      )}
      <ul className="coop-grid" data-testid={`${prefix}-list`}>
        {listings.map(r => {
          const title = transfers ? r.title || r.address : r.address || r.title;
          return (
            <li key={r.url} data-testid={`${prefix}-item`}>
              <a className="coop-offer" href={r.builder_url || r.url} target="_blank" rel="noopener noreferrer">
                <div className="coop-photo">
                  <ListingPhoto src={r.image_url} testId="coop-thumb" onPhotoError={onPhotoError} />
                  {r.bezirk && <span data-testid={`${prefix}-district`}>{r.bezirk}</span>}
                </div>
                <div className="coop-facts" data-testid={`${prefix}-specs`}>
                  <div className="coop-price">
                    <div data-testid={`${prefix}-rent`}>
                      {r.price_total != null ? <><strong>€{euros.format(r.price_total)}</strong> / month</> : 'Rent on request'}
                    </div>
                    {r.own_funds != null && <span data-testid="coop-capital">Equity €{euros.format(r.own_funds)}</span>}
                  </div>
                  <h2 data-testid={transfers ? 'private-title' : 'coop-address'}>{title || 'Co-op flat'}</h2>
                  <div className="coop-meta">
                    {r.rooms != null && <span data-testid={`${prefix}-rooms`}>{Math.round(r.rooms)} {Math.round(r.rooms) === 1 ? 'room' : 'rooms'}</span>}
                    {r.area_m2 != null && <span data-testid={`${prefix}-area`}>{area.format(r.area_m2)} m²</span>}
                    {!!r.special_features?.length && <span data-testid="coop-features">{r.special_features.join(' · ')}</span>}
                  </div>
                  <div className="mb-3"><TransitDistances transit={r.transit} /></div>
                  <div className="coop-source">
                    <span data-testid="coop-dev">{transfers ? 'Willhaben' : r.bautraeger || 'MyGEWO'}</span>
                    {r.posted && <span>{r.posted}</span>}
                    <span>{transfers ? 'View ad' : 'View offer'}
                      <svg aria-hidden="true" width="17" height="17" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.7">
                        <path d="M4 16 16 4M5 4h11v11" />
                      </svg>
                    </span>
                  </div>
                </div>
              </a>
              <CoopNeighbourhood places={r.places} transit={r.transit} />
            </li>
          );
        })}
      </ul>
      {listings.some(row => row.transit) && <div className="flex flex-wrap items-baseline gap-x-3"><TransitCredit /><PlaceCredit /></div>}
    </>
  );
}
