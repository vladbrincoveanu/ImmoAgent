'use client';

import { MapListing } from '@/lib/types';
import { SlimListingCard } from './SlimListingCard';
import type { PhotoErrorHandler } from './ListingPhoto';

interface CompactListingStripProps {
  listings: (MapListing & { image_url: string })[];
  highlightedId: string | null;
  onClick: (listing: MapListing) => void;
  onPhotoError: PhotoErrorHandler;
}

export function CompactListingStrip({ listings, highlightedId, onClick, onPhotoError }: CompactListingStripProps) {
  return (
    <div className="map-strip" data-testid="compact-listings-strip">
      <div className="map-line">
        <strong>{listings.length} listing{listings.length === 1 ? '' : 's'}</strong>
        <span>{highlightedId ? 'Tap again for details' : 'Tap to locate on map'}</span>
      </div>
      <div className="map-deck">
        {listings.map(listing => (
          <SlimListingCard key={listing._id} listing={listing} selected={highlightedId === listing._id}
            onPhotoError={onPhotoError} onClick={() => onClick(listing)} />
        ))}
      </div>
    </div>
  );
}
