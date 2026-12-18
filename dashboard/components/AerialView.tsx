'use client';

import { useEffect, useRef } from 'react';
import type { Coordinates } from '@/lib/types';
import styles from './AerialView.module.css';

// The city's WMTS uses Web Mercator with row before column. Show the area
// around a verified entrance only, never a district centre or street estimate.
export function AerialView({ entrance, onError, thumbnail = false }: {
  entrance: Coordinates;
  onError: () => void;
  thumbnail?: boolean;
}) {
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
        <img key={i} alt="" width="256" height="256" loading={thumbnail ? 'lazy' : 'eager'} referrerPolicy="no-referrer" onError={onError}
          src={`https://maps.wien.gv.at/wmts/lb/farbe/google3857/${zoom}/${top + Math.floor(i / 3)}/${left + i % 3}.jpeg`} />
      ))}
      <svg className={styles.pin} style={{ left: (x - left) / 3 * 100 + '%', top: pinY + '%' }}
        width={thumbnail ? 24 : 38} height={thumbnail ? 29 : 46} viewBox="0 0 38 46">
        <path d="M19 44C13 37 2 27 2 19a17 17 0 1 1 34 0c0 8-11 18-17 25Z"
          fill="var(--p-action)" stroke="white" strokeWidth="2.5" />
        <circle cx="19" cy="19" r="6" fill="white" />
      </svg>
    </span>
  );
}
