'use client';

import { useEffect, useState } from 'react';
import { eur } from '@/lib/financing';
import { Facts } from './PropertyFacts';
import styles from './ListingDetail.module.css';
import { ListingDetail as ListingDetailType } from '@/lib/types';

interface CommuteAndRentPanelProps {
  listing: ListingDetailType;
  destination: { lat: number; lon: number; name: string } | null;
  rental: boolean;
}

interface CommuteData {
  recommended: { minutes: number; mode: 'transit' | 'walk' };
  walk: { minutes: number; km: number };
  transit: { minutes: number; route: { from: string; to: string; transfer: string | null } } | null;
}

interface RentData {
  monthly_rent_eur: number;
  annual_rent_eur: number;
  gross_yield_pct: number;
  net_yield_pct: number;
  rent_per_m2: number;
  is_above_market: boolean;
}

export function CommuteAndRentPanel({ listing, rental, destination }: CommuteAndRentPanelProps) {
  const { lat: destLat, lon: destLon, name: destName = '' } = destination ?? {};
  const [commute, setCommute] = useState<CommuteData | null>(null);
  const [rent, setRent] = useState<RentData | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setCommute(null);
    setRent(null);

    const { lat, lon } = listing.coordinates ?? {};

    const fetches: Array<Promise<void>> = [];

    if (listing.coordinate_source === 'exact' && lat != null && lon != null && destLat != null && destLon != null) {
      fetches.push(
        fetch(`/api/commute?lat=${lat}&lon=${lon}&dest_lat=${destLat}&dest_lon=${destLon}&dest_name=${encodeURIComponent(destName)}`)
          .then(r => r.ok ? r.json() : null)
          .then((d) => { if (!cancelled && d?.walk && d?.recommended) setCommute(d); })
          .catch(() => {})
      );
    }
    if (!rental && listing.area_m2 && listing.price_total) {
      const qs = new URLSearchParams({
        area_m2: String(listing.area_m2),
        price_total: String(listing.price_total),
        ...(listing.bezirk ? { bezirk: listing.bezirk } : {}),
      });
      fetches.push(
        fetch(`/api/rent-estimate?${qs.toString()}`)
          .then(r => r.ok ? r.json() : null)
          .then((d) => { if (!cancelled && d?.monthly_rent_eur != null) setRent(d); })
          .catch(() => {})
      );
    }

    Promise.all(fetches).finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [listing, rental, destLat, destLon, destName]);

  if (loading && !commute && !rent) {
    return <p className={styles.note} data-testid="commute-rent-loading">Loading local estimates…</p>;
  }
  if (!commute && !rent) return null;
  const place = destName.split(/[()]/)[0].trim();
  return (
    <div data-testid="commute-rent-section">
      {commute && <div data-testid="commute-panel">
        <h3>{place ? 'Commute to ' + place : 'Your commute'}</h3>
        <p className={styles.note}>About {commute.recommended.minutes} min {commute.recommended.mode === 'transit' ? 'by U-Bahn' : 'on foot'}</p>
        <Facts rows={[
          ['Walking', commute.walk.minutes + ' min · ' + commute.walk.km + ' km'],
          ['By U-Bahn', commute.transit && commute.transit.minutes + ' min'],
          ['Stations', commute.transit?.route && commute.transit.route.from + ' to ' + commute.transit.route.to],
        ]} />
      </div>}
      {rent && <div data-testid="rent-panel">
        <h3>Estimated local rent</h3>
        <p className={styles.note}>Based on {eur(rent.rent_per_m2)} per m² each month.</p>
        <Facts rows={[
          ['Monthly rent', eur(rent.monthly_rent_eur)], ['Annual rent', eur(rent.annual_rent_eur)],
          ['Gross yield', rent.gross_yield_pct + '%'], ['Net yield', rent.net_yield_pct + '%'],
        ]} />
        {rent.is_above_market && <p className={styles.note}>Gross yield falls below the 3.5% benchmark.</p>}
        {rent.gross_yield_pct >= 4.5 && <p className={styles.note}>Gross yield meets the 4.5% high-yield threshold.</p>}
      </div>}
    </div>
  );
}
