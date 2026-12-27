import { useEffect, useState } from 'react';
import { eur } from '@/lib/financing';
import type { ListingDetail, ListingBase } from '@/lib/types';
import { ListingPhoto, usePhotographedListings } from './ListingPhoto';
import { TransitDistances } from './TransitDistances';
import { DistrictTrendChart } from './DistrictTrendChart';
import { sourceLink } from '@/lib/listing-link';
import { PriceComparison } from './BuyerSummary';
import { Icon } from './PropertyFacts';
import styles from './ListingDetail.module.css';

type Comparable = Pick<ListingBase, '_id' | 'url' | 'image_url' | 'title' | 'rooms' | 'area_m2' |
  'price_total' | 'transit'> & { price_per_m2: number; better_deal: boolean };

export function ListingMarket({ listing }: { listing: ListingDetail }) {
  const [similar, setSimilar] = useState<Comparable[]>([]);
  const { listings, onPhotoError } = usePhotographedListings(similar);

  useEffect(() => {
    if (!listing.bezirk) return;
    const controller = new AbortController();
    const { signal } = controller;
    const base = '/api/listings/' + listing._id;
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
      {listing.bezirk && listing.price_sample ? <PriceComparison facts={listing} /> : <p>No district comparison available.</p>}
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
                eur(home.price_per_m2) + '/m²'].filter(Boolean).join(' · ')}</p>
              {home.better_deal && <span>Lower price per m²</span>}
            </div>
            <TransitDistances transit={home.transit} variant="compact" />
          </a>
        ))}
      </div>}
    </>
  );
}
