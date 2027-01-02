'use client';

import { ListingMark } from './AccountStatus';
import { purchaseWarning } from './BuyerSummary';
import { TransitDistances } from './TransitDistances';
import { useContext, useEffect, useRef } from 'react';
import { eur } from '@/lib/financing';
import { moveInStatus } from '@/lib/purchase-tenure';
import { locationLabel } from '@/lib/location-label';
import { MapListing } from '@/lib/types';
import { FirstPaint } from '@/lib/useFilters';
import { formatPrice, SOURCE_LABELS } from '@/lib/utils';
import { ListingPhoto, type PhotoErrorHandler } from './ListingPhoto';

interface SlimListingCardProps {
  listing: MapListing;
  selected: boolean;
  onClick: () => void;
  onPhotoError: PhotoErrorHandler;
}

export function SlimListingCard({ listing, selected, onClick, onPhotoError }: SlimListingCardProps) {
  const button = useRef<HTMLButtonElement>(null);
  // On a slow phone, photos in the first paint would hold back the scripts that make the page work.
  const preview = useContext(FirstPaint);

  useEffect(() => {
    if (selected) button.current?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [selected]);

  const { price_total, area_m2, rooms, bezirk, score, is_genossenschaft } = listing;
  const warning = purchaseWarning(listing, price_total);
  const address = listing.entrance_label ?? listing.street_label;
  const facts = [
    area_m2 != null && `${area_m2.toLocaleString('en-GB', { maximumFractionDigits: 1 })} m²`,
    rooms != null && `${rooms} ${rooms === 1 ? 'room' : 'rooms'}`,
    listing.hwb_grade && 'HWB ' + listing.hwb_grade,
    listing.commission_free && 'Provisionsfrei',
    !is_genossenschaft && price_total && area_m2 && `€${Math.round(price_total / area_m2).toLocaleString('en-GB')}/m²`,
  ].filter(Boolean);

  return (
    <button ref={button} type="button" aria-pressed={selected} data-testid="slim-listing-card"
      data-id={listing._id} onClick={onClick} className="map-result">
      {listing.image_url && (
        <span className="map-thumb">
          {!preview && <ListingPhoto src={listing.image_url} onPhotoError={onPhotoError} />}
          <ListingMark id={listing._id} />
        </span>
      )}
      <span className="map-info">
        <span className="map-line">
          <strong data-testid="price">
            {formatPrice(price_total, listing.price_is_estimated)}
            {is_genossenschaft && <small> / month</small>}
          </strong>
          {!listing.image_url && <ListingMark id={listing._id} />}
          {score != null && <span data-testid="score">Score {Math.round(score)}</span>}
        </span>
        <span data-testid="title" className="map-title">{listing.title}</span>
        {address && <span className="map-address">{address}</span>}
        <span data-testid="sub" className="map-specs">{facts.join(' · ')}</span>
        {!is_genossenschaft && <span className="text-sm font-medium" data-testid="move-in">{moveInStatus(listing)}</span>}
        {warning && <span className="text-sm">{warning}</span>}
        {listing.financing && <span className="map-specs" data-testid="map-financing">
          {Math.round(listing.financing.ltv_pct)}% loan · {eur(listing.financing.cash_needed_eur)} cash
        </span>}
        <TransitDistances transit={listing.transit} variant="compact" />
        <span className="map-line map-location">
          <span>{!address && bezirk && `${bezirk} · `}{locationLabel[listing.coordinate_source]}
            {!is_genossenschaft && SOURCE_LABELS[listing.source_enum] && ` · ${SOURCE_LABELS[listing.source_enum]}`}
          </span>
          {selected && <span className="map-mobile-action">View details →</span>}
        </span>
      </span>
    </button>
  );
}
