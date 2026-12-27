'use client';

import { ListingMark } from './AccountStatus';
import { purchaseWarning } from './BuyerSummary';
import { TransitDistances } from './TransitDistances';
import { eur } from '@/lib/financing';
import { moveInStatus } from '@/lib/purchase-tenure';
import { locationLabel } from '@/lib/location-label';
import { MapListing } from '@/lib/types';
import { formatPrice } from '@/lib/utils';
import { ListingPhoto, type PhotoErrorHandler } from './ListingPhoto';

interface SelectedCardProps {
  listing: MapListing;
  onClose: () => void;
  onViewDetails: (id: string) => void;
  onPhotoError: PhotoErrorHandler;
}

export function SelectedCard({ listing, onClose, onViewDetails, onPhotoError }: SelectedCardProps) {
  const { price_total, area_m2, score, is_genossenschaft } = listing;
  const warning = purchaseWarning(listing, price_total);
  const address = listing.entrance_label ?? listing.street_label;
  return (
    <div data-testid="selected-card" className="map-selection">
      <button data-testid="selected-close" className="map-close" type="button" onClick={onClose} aria-label="Close">
        <svg width="20" height="20" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.7" aria-hidden="true">
          <path d="M4 4l12 12M4 16 16 4" />
        </svg>
      </button>
      {listing.image_url && <ListingPhoto className="map-cover" src={listing.image_url} onPhotoError={onPhotoError} />}
      <div className="map-selection-info">
        <div className="map-line">
          <strong data-testid="price">
            {formatPrice(price_total, listing.price_is_estimated)}
            {is_genossenschaft && <small> / month</small>}
          </strong>
          <ListingMark id={listing._id} />
          <span className="map-location">{locationLabel[listing.coordinate_source]}</span>
        </div>
        <div data-testid="title" className="map-title">{listing.title}</div>
        {address && <div className="map-address">{address}</div>}
        {!is_genossenschaft && <p className="text-sm font-medium" data-testid="move-in">{moveInStatus(listing)}</p>}
        {warning && <p className="text-sm">{warning}</p>}
        {listing.financing && <span className="map-specs" data-testid="map-financing">
          {Math.round(listing.financing.ltv_pct)}% loan · {eur(listing.financing.cash_needed_eur)} cash
        </span>}
        <div className="map-specs">
          {area_m2 != null && <span data-testid="fact-m2">{area_m2.toFixed(1)} m²</span>}
          {!is_genossenschaft && !!price_total && !!area_m2 && (
            <span data-testid="fact-eur-m2">€{Math.round(price_total / area_m2).toLocaleString('en-GB')}/m²</span>
          )}
          {score != null && <span data-testid="fact-score">Score {Math.round(score)}</span>}
        </div>
        <div className="mt-2"><TransitDistances transit={listing.transit} variant="compact" /></div>
        <button data-testid="view-listing-cta" className="map-cta" onClick={() => onViewDetails(listing._id)}>
          View listing
        </button>
      </div>
    </div>
  );
}
