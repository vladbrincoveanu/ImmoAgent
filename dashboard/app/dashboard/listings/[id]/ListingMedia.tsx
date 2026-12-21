'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { AerialView } from '@/components/AerialView';
import { GalleryControls, ListingPhoto, useGallery } from '@/components/ListingPhoto';
import type { Coordinates } from '@/lib/types';
import styles from './listing.module.css';

export function ListingMedia({ gallery, fallback, entrance, title }: {
  gallery: string[];
  fallback: string[];
  entrance: Coordinates | null;
  title: string;
}) {
  const { src: photo, swipe, onPhotoError, ...controls } = useGallery(gallery, fallback);
  const [aerialFailed, setAerialFailed] = useState(false);
  const [opened, setOpened] = useState(false);
  const viewer = useRef<HTMLDialogElement>(null);
  const onAerialError = useCallback(() => setAerialFailed(true), []);

  useEffect(() => {
    if (opened) viewer.current?.showModal();
  }, [opened]);

  if (!photo && (!entrance || aerialFailed)) return null;

  const label = photo ? 'Listing photo' : 'Aerial view';

  return (
    <div className={styles.media} {...swipe}>
      {/* Keep one copy of the image, even if the server forbids caching.
          Only the enlarge button is interactive until the dialog opens. */}
      <dialog ref={viewer} aria-label={label + ' for ' + title} className={styles.viewer}
        aria-hidden={!opened} onClose={() => setOpened(false)}
        onKeyDown={event => {
          if (controls.count > 1 && event.key === 'ArrowLeft') controls.step(-1);
          if (controls.count > 1 && event.key === 'ArrowRight') controls.step(1);
        }}
        onClick={event => { if (event.target === event.currentTarget) viewer.current?.close(); }}>
        {opened && <button type="button" aria-label="Close image" onClick={() => viewer.current?.close()}>
          <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor"
            strokeWidth="2" strokeLinecap="round" aria-hidden="true"><path d="M5 5l14 14M19 5 5 19" /></svg>
        </button>}
        {photo ? (
          <ListingPhoto src={photo} alt={`Listing image for ${title}`} loading="eager"
            onPhotoError={onPhotoError} />
        ) : entrance && (
          <div className={styles.aerial}>
            <AerialView entrance={entrance} onError={onAerialError} />
            {opened && <a className={styles.caption} href="https://www.wien.gv.at/stadtplanung/orthofoto-stadtplansuche"
              target="_blank" rel="noopener noreferrer">Aerial view · Stadt Wien</a>}
          </div>
        )}
        {opened && <GalleryControls {...controls} />}
      </dialog>
      <button className={styles.enlarge} type="button" aria-label={`Enlarge ${label.toLowerCase()}`}
        aria-haspopup="dialog" onClick={() => setOpened(true)}>
        {!photo && <span className={styles.caption}>Aerial view · Stadt Wien</span>}
        <span className={styles.expandIcon}>
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"
            strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M4 10V4h6M14 4h6v6M20 14v6h-6M10 20H4v-6" />
          </svg>
        </span>
      </button>
      <GalleryControls {...controls} />
    </div>
  );
}
