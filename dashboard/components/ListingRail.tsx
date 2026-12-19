'use client';

import type { PhotoErrorHandler } from './ListingPhoto';
import { MapListing } from '@/lib/types';
import { SlimListingCard } from './SlimListingCard';
import { SortOption } from '@/lib/filters';

interface ListingRailProps {
  listings: MapListing[];
  onPhotoError: PhotoErrorHandler;
  selectedId: string | null;
  onSelect: (id: string) => void;
  sortMode: SortOption;
  rental?: boolean;
  onSortChange: (s: SortOption) => void;
  noCoordCount?: number;
}

const SORT_OPTIONS: Array<{ value: SortOption; label: string }> = [
  { value: 'score_desc', label: 'Score · high to low' },
  { value: 'price_asc', label: 'Price · low to high' },
  { value: 'price_desc', label: 'Price · high to low' },
  { value: 'date_desc', label: 'Date · newest first' },
  { value: 'area_desc', label: 'Area · largest first' },
];

export function ListingRail({ listings, onPhotoError, selectedId, onSelect, sortMode, rental, onSortChange, noCoordCount = 0 }: ListingRailProps) {
  return (
    <aside
      data-testid="listing-rail"
      className="map-rail"
    >
      <div className="map-rail-header">
        <span className="flex flex-col">
          <span data-testid="rail-count" className="text-lg font-medium">
            {listings.length} in view
          </span>
          {noCoordCount > 0 && (
            <span data-testid="rail-no-coord" className="text-sm text-neutral-600">
              {noCoordCount} without map location
            </span>
          )}
        </span>
        <select
          aria-label="Sort listings"
          data-testid="rail-sort"
          value={rental && sortMode === 'score_desc' ? 'date_desc' : sortMode}
          onChange={(e) => onSortChange(e.target.value as SortOption)}
          className="text-sm text-neutral-700 bg-transparent border-0 cursor-pointer"
        >
          {SORT_OPTIONS.filter(o => !rental || o.value !== 'score_desc').map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </select>
      </div>
      <div className="map-scroll">
        {listings.map((l) => (
          <SlimListingCard
            key={l._id}
            listing={l}
            onPhotoError={onPhotoError}
            selected={l._id === selectedId}
            onClick={() => onSelect(l._id)}
          />
        ))}
      </div>
    </aside>
  );
}
