'use client';

import { useEffect, useState } from 'react';
import { Facts } from './PropertyFacts';
import styles from './ListingDetail.module.css';
import { ListingDetail as ListingDetailType } from '@/lib/types';

interface CommuteData {
  recommended: { minutes: number; mode: 'transit' | 'walk' };
  walk: { minutes: number; km: number };
  transit: { minutes: number; route: { from: string; to: string; transfer: string | null } } | null;
}

type Destination = { lat: number; lon: number; name: string } | null;

export function CommutePanel({ listing, destination }: { listing: ListingDetailType; destination: Destination }) {
  const { lat: destLat, lon: destLon, name: destName = '' } = destination ?? {};
  const [commute, setCommute] = useState<CommuteData | null>(null);

  useEffect(() => {
    let cancelled = false;
    setCommute(null);
    const { lat, lon } = listing.coordinates ?? {};
    if (listing.coordinate_source === 'exact' && lat != null && lon != null && destLat != null && destLon != null) {
      fetch(`/api/commute?lat=${lat}&lon=${lon}&dest_lat=${destLat}&dest_lon=${destLon}&dest_name=${encodeURIComponent(destName)}`)
        .then(r => r.ok ? r.json() : null)
        .then((d) => { if (!cancelled && d?.walk && d?.recommended) setCommute(d); })
        .catch(() => {});
    }
    return () => { cancelled = true; };
  }, [listing, destLat, destLon, destName]);

  if (!commute) return null;
  const place = destName.split(/[()]/)[0].trim();
  return (
    <div data-testid="commute-panel">
      <h3>{place ? 'Commute to ' + place : 'Your commute'}</h3>
      <p className={styles.note}>About {commute.recommended.minutes} min {commute.recommended.mode === 'transit' ? 'by U-Bahn' : 'on foot'}</p>
      <Facts rows={[
        ['Walking', commute.walk.minutes + ' min · ' + commute.walk.km + ' km'],
        ['By U-Bahn', commute.transit && commute.transit.minutes + ' min'],
        ['Stations', commute.transit?.route && commute.transit.route.from + ' to ' + commute.transit.route.to],
      ]} />
    </div>
  );
}
