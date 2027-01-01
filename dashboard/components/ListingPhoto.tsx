'use client';

import { useCallback, useEffect, useMemo, useRef, useState, type TouchEvent } from 'react';
import { isPhotoUrl } from '@/lib/listing-photo';
import styles from './ListingPhoto.module.css';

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

// Browse the publisher's gallery, or show the ad's single photo when there is none.
export function useGallery(gallery: string[], fallback: string[]) {
  const [failed, setFailed] = useState<string[]>([]);
  const [selected, setSelected] = useState(0);
  const touch = useRef<{ x: number; y: number } | null>(null);
  const works = (src: string) => !failed.includes(src);
  const found = gallery.filter(works);
  const photos = found.length ? found : fallback.filter(works).slice(0, 1);
  const count = photos.length;
  const index = Math.min(selected, Math.max(count - 1, 0));
  const step = (by: number) => setSelected((index + by + count) % count);

  // Load the photos around this one, so the next tap or swipe shows a picture instead of an empty box.
  // Look further ahead once the buyer starts browsing.
  const nearby = count < 2 ? '' : (selected ? [1, -1, 2, 3] : [1, -1])
    .map(by => photos[(index + by + count) % count]).join('\n');
  useEffect(() => {
    for (const src of new Set(nearby.split('\n').filter(Boolean))) {
      const image = new Image();
      image.referrerPolicy = 'no-referrer';
      image.fetchPriority = 'low';
      image.src = src;
    }
  }, [nearby]);

  return {
    src: photos[index] as string | undefined, index, count, step,
    onPhotoError: (src: string) => setFailed(previous => [...previous, src]),
    swipe: count > 1 ? {
      onTouchStart: (event: TouchEvent) => {
        const { clientX: x, clientY: y } = event.touches[0];
        // Dragging a zoomed photo pans it.
        touch.current = event.touches.length === 1 && window.visualViewport?.scale === 1 ? { x, y } : null;
      },
      onTouchEnd: (event: TouchEvent) => {
        if (!touch.current) return;
        const x = event.changedTouches[0].clientX - touch.current.x;
        const y = event.changedTouches[0].clientY - touch.current.y;
        touch.current = null;
        if (Math.abs(x) > 40 && Math.abs(x) > 2 * Math.abs(y)) step(x < 0 ? 1 : -1);
      },
    } : {},
  };
}

export function GalleryControls({ index, count, step }: Pick<ReturnType<typeof useGallery>, 'index' | 'count' | 'step'>) {
  if (count < 2) return null;
  return (
    <div className={styles.controls}>
      {([['Previous photo', -1, 'm15 5-7 7 7 7'], ['Next photo', 1, 'm9 5 7 7-7 7']] as const).map(([label, by, path]) =>
        <button key={label} type="button" aria-label={label} onClick={() => step(by)}>
          <svg aria-hidden="true" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor"
            strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d={path} /></svg>
        </button>)}
      <span role="status"><span className="sr-only">Photo </span>{index + 1} / {count}</span>
    </div>
  );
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
    <img key={src} ref={image} src={src} alt={alt} width={640} height={400} loading={loading}
      decoding={loading === 'eager' ? 'sync' : undefined} referrerPolicy="no-referrer"
      data-testid={testId} className={className} onLoad={event => markThumbnail(event.currentTarget)}
      onError={() => onPhotoError(src)} />
  );
}
