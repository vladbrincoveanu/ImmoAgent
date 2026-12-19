'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { isPhotoUrl } from '@/lib/listing-photo';

export type PhotoErrorHandler = (src: string) => void;

// Hide unusable thumbnails without dropping co-op offers or changing their counts.
export function useListingPhotos<T extends { image_url: string | null }>(rows: T[]) {
  const [failed, setFailed] = useState<Set<string>>(() => new Set());
  const onPhotoError = useCallback((src: string) => {
    setFailed(previous => previous.has(src) ? previous : new Set(previous).add(src));
  }, []);
  const listings = useMemo(() => rows.map(row =>
    row.image_url == null || (isPhotoUrl(row.image_url) && !failed.has(row.image_url))
      ? row : { ...row, image_url: null }
  ), [rows, failed]);

  return { listings, onPhotoError };
}

export function usePhotographedListings<T extends { image_url: string | null }>(rows: T[]) {
  const { listings, onPhotoError } = useListingPhotos(rows);
  const photographed = useMemo(() => listings.filter((row): row is T & { image_url: string } =>
    row.image_url != null
  ), [listings]);
  return { listings: photographed, onPhotoError };
}

// Some providers only supply a small floor plan. Keep those legible and uncropped.
function markThumbnail(image: HTMLImageElement) {
  image.toggleAttribute('data-small', image.naturalWidth < 360 || image.naturalHeight < 210);
}

export function ListingPhoto({ src, onPhotoError, className, testId, alt = '', loading = 'lazy' }: {
  src: string;
  onPhotoError: PhotoErrorHandler;
  className?: string;
  testId?: string;
  alt?: string;
  loading?: 'lazy' | 'eager';
}) {
  const image = useRef<HTMLImageElement>(null);

  useEffect(() => {
    // Server-rendered co-op photos can fail before React attaches onError.
    const element = image.current;
    if (!element?.complete) return;
    if (element.naturalWidth) markThumbnail(element);
    else onPhotoError(src);
  }, [src, onPhotoError]);

  return (
    <img key={src} ref={image} src={src} alt={alt} width={640} height={400} loading={loading} referrerPolicy="no-referrer"
      data-testid={testId} className={className} onLoad={event => markThumbnail(event.currentTarget)}
      onError={() => onPhotoError(src)} />
  );
}
