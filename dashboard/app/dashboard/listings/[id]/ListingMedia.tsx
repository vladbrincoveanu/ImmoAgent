'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { ListingPhoto } from '@/components/ListingPhoto';
import type { Coordinates } from '@/lib/types';
import styles from './listing.module.css';

// The city's WMTS uses Web Mercator with row before column. Show the area
// around a verified entrance only, never a district centre or street estimate.
function AerialView({ entrance, onError }: { entrance: Coordinates; onError: () => void }) {
  const tiles = useRef<HTMLSpanElement>(null);
  const zoom = 19;
  const scale = 2 ** zoom;
  const x = (entrance.lon + 180) / 360 * scale;
  const y = (1 - Math.asinh(Math.tan(entrance.lat * Math.PI / 180)) / Math.PI) / 2 * scale;
  const left = Math.floor(x) - 1;
  const top = Math.floor(y) - 1;
  const pinY = (y - top) / 3 * 100;
  // The tile grid is square. Keep the entrance centred wherever the
  // crop permits, without revealing an edge in portrait or landscape.
  const offset = `clamp(100% - 100cqw, 50% - ${pinY}cqw, 0px)`;

  useEffect(() => {
    // An image can fail before the server-rendered page hydrates.
    const images = tiles.current?.querySelectorAll('img');
    if (images && Array.from(images).some(img => img.complete && !img.naturalWidth)) onError();
  }, [onError]);

  return (
    <span ref={tiles} className={styles.tiles} style={{ top: offset }} aria-hidden="true">
      {Array.from({ length: 9 }, (_, i) => (
        <img key={i} alt="" width="256" height="256" referrerPolicy="no-referrer" onError={onError}
          src={`https://maps.wien.gv.at/wmts/lb/farbe/google3857/${zoom}/${top + Math.floor(i / 3)}/${left + i % 3}.jpeg`} />
      ))}
      <svg className={styles.pin} style={{ left: (x - left) / 3 * 100 + '%', top: pinY + '%' }}
        width="38" height="46" viewBox="0 0 38 46">
        <path d="M19 44C13 37 2 27 2 19a17 17 0 1 1 34 0c0 8-11 18-17 25Z"
          fill="var(--p-action)" stroke="white" strokeWidth="2.5" />
        <circle cx="19" cy="19" r="6" fill="white" />
      </svg>
    </span>
  );
}

export function ListingMedia({ photos, entrance, title }: {
  photos: string[];
  entrance: Coordinates | null;
  title: string;
}) {
  const [index, setIndex] = useState(0);
  const [aerialFailed, setAerialFailed] = useState(false);
  const [opened, setOpened] = useState(false);
  const viewer = useRef<HTMLDialogElement>(null);
  const photo = photos[index];
  const onAerialError = useCallback(() => setAerialFailed(true), []);

  useEffect(() => {
    if (opened) viewer.current?.showModal();
  }, [opened]);

  if (!photo && (!entrance || aerialFailed)) return null;

  const label = photo ? 'Listing photo' : 'Aerial view';

  return (
    <div className={styles.media}>
      {/* Keep one copy of the image, even if the server forbids caching.
          Only the enlarge button is interactive until the dialog opens. */}
      <dialog ref={viewer} aria-label={label + ' for ' + title} className={styles.viewer}
        aria-hidden={!opened} onClose={() => setOpened(false)}
        onClick={event => { if (event.target === event.currentTarget) viewer.current?.close(); }}>
        {opened && <button type="button" aria-label="Close image" onClick={() => viewer.current?.close()}>
          <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor"
            strokeWidth="2" strokeLinecap="round" aria-hidden="true"><path d="M5 5l14 14M19 5 5 19" /></svg>
        </button>}
        {photo ? (
          <ListingPhoto src={photo} alt={`Listing image for ${title}`} loading="eager"
            onPhotoError={() => setIndex(index + 1)} />
        ) : entrance && (
          <div className={styles.aerial}>
            <AerialView entrance={entrance} onError={onAerialError} />
            {opened && <a className={styles.caption} href="https://www.wien.gv.at/stadtplanung/orthofoto-stadtplansuche"
              target="_blank" rel="noopener noreferrer">Aerial view · Stadt Wien</a>}
          </div>
        )}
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
    </div>
  );
}
