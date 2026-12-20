import { useEffect, useState } from 'react';
import { eur } from '@/lib/financing';
import type { ListingDetail, ListingBase } from '@/lib/types';
import { ListingPhoto, usePhotographedListings } from './ListingPhoto';
import { TransitDistances } from './TransitDistances';
import { DistrictTrendChart } from './DistrictTrendChart';
import { sourceLink } from '@/lib/listing-link';
import { Facts, Icon } from './PropertyFacts';
import styles from './ListingDetail.module.css';

interface DistrictStats {
  district: string;
  total_in_district: number;
  avg_price: number | null;
  avg_price_per_m2: number | null;
  min_price: number | null;
  max_price: number | null;
  this_listing: {
    price_per_m2: number | null;
    price_vs_avg_pct: number | null;
    price_per_m2_vs_avg_pct: number | null;
  };
  matching_budget: number;
  avg_ubahn_minutes: number | null;
  avg_school_minutes: number | null;
}

type Comparable = Pick<ListingBase, '_id' | 'url' | 'image_url' | 'title' | 'rooms' | 'area_m2' |
  'price_total' | 'score' | 'transit'> & { price_per_m2: number; better_deal: boolean };

function difference(value: number | null) {
  if (value == null) return null;
  if (!value) return 'At district average';
  return Math.abs(value) + '% ' + (value > 0 ? 'above' : 'below') + ' district average';
}

function Comparison({ stats }: { stats: DistrictStats }) {
  const subject = stats.this_listing.price_per_m2;
  const average = stats.avg_price_per_m2;
  const unitDifference = difference(stats.this_listing.price_per_m2_vs_avg_pct);
  if (stats.total_in_district === 1) {
    return <p>Only one listing in {stats.district}. A price comparison needs more homes.</p>;
  }
  return (
    <div data-testid="district-comparison">
      <h3>Asking prices in {stats.district}</h3>
      {subject != null && average != null && average > 0 && (
        <div className={styles.comparison}>
          <div>This home <strong>{eur(subject)} / m²</strong></div>
          <div><span style={{ width: subject / Math.max(average, subject) * 100 + '%' }} /></div>
          <div>District average <strong>{eur(average)} / m²</strong></div>
          <div><span style={{ width: average / Math.max(average, subject) * 100 + '%' }} /></div>
          {unitDifference && <p>Price per m² · {unitDifference}</p>}
        </div>
      )}
      <Facts rows={[
        ['Listings', stats.total_in_district], ['Up to €500,000', stats.matching_budget],
        ['Average price', stats.avg_price != null ? eur(stats.avg_price) : null],
        ['Total asking price', difference(stats.this_listing.price_vs_avg_pct)],
        ['Price range', stats.min_price && stats.max_price ? eur(stats.min_price) + ' – ' + eur(stats.max_price) : null],
        ['Avg. walk to U-Bahn', stats.avg_ubahn_minutes != null ? stats.avg_ubahn_minutes + ' min' : null],
        ['Avg. walk to school', stats.avg_school_minutes != null ? stats.avg_school_minutes + ' min' : null],
      ]} />
    </div>
  );
}

export function ListingMarket({ listing }: { listing: ListingDetail }) {
  const [stats, setStats] = useState<DistrictStats | null>();
  const [similar, setSimilar] = useState<Comparable[]>([]);
  const { listings, onPhotoError } = usePhotographedListings(similar);

  useEffect(() => {
    if (!listing.bezirk) return;
    const controller = new AbortController();
    const { signal } = controller;
    const base = '/api/listings/' + listing._id;
    fetch(base + '/zone-stats', { signal })
      .then(response => response.ok ? response.json() : null)
      .then(data => { if (!signal.aborted) setStats(data?.total_in_district > 0 ? data : null); })
      .catch(() => { if (!signal.aborted) setStats(null); });
    fetch(base + '/comparables', { signal })
      .then(response => response.ok ? response.json() : null)
      .then(data => {
        if (!signal.aborted) setSimilar((data?.comparables ?? []).filter((row: Comparable) => sourceLink(row.url)));
      })
      .catch(() => { if (!signal.aborted) setSimilar([]); });
    return () => controller.abort();
  }, [listing]);

  return (
    <>
      {stats ? <Comparison stats={stats} /> : <p>
        {listing.bezirk && stats === undefined ? 'Loading district prices…' : 'No district comparison available.'}
      </p>}
      {listing.bezirk && <DistrictTrendChart bezirk={listing.bezirk} />}
      {listings.length > 0 && <div className={styles.similar} data-testid="comparables-section">
        <h3>Comparable listings</h3>
        <p>Similar size and price in the same district</p>
        {listings.map(home => (
          <a key={home._id} href={home.url} data-provider target="_blank" rel="noopener noreferrer">
            <ListingPhoto src={home.image_url} onPhotoError={onPhotoError} />
            <div>
              <strong>{home.price_total != null && eur(home.price_total)} <Icon path="M5 19 19 5M6 5h13v13" /></strong>
              <p>{home.title || 'Apartment in ' + listing.bezirk}</p>
              <p>{[home.area_m2 + ' m²', home.rooms && home.rooms + (home.rooms === 1 ? ' room' : ' rooms'),
                eur(home.price_per_m2) + '/m²', home.score != null && 'Default score ' + home.score].filter(Boolean).join(' · ')}</p>
              {home.better_deal && <span>Lower price per m²</span>}
            </div>
            <TransitDistances transit={home.transit} variant="compact" />
          </a>
        ))}
      </div>}
    </>
  );
}
