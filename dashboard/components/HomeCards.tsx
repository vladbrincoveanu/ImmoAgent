'use client';

import type { ReactNode } from 'react';
import { districts } from '@/lib/district-names';
import type { UmlandHome } from '@/lib/umland';
import type { House } from '@/lib/vienna-houses';
import { SOURCE_LABELS, formatPrice } from '@/lib/utils';
import { Arrow } from './Arrow';
import { FavouriteButtons } from './Favourites';
import { TimeOnMarketBadge } from './MarketBadges';
import { ListingPhoto, useListingPhotos, type PhotoErrorHandler } from './ListingPhoto';

const grid = 'grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4';
const number = new Intl.NumberFormat('en-GB', { maximumFractionDigits: 1 });
const districtName = (postcode: number) => districts[Math.floor(postcode / 10) % 100 - 1];

function distance({ exact, km }: UmlandHome) {
  if (!exact) return `About ${km} km`;
  return km < 1 ? `${Math.max(50, Math.round(km * 20) * 50)} m` : `${number.format(km)} km`;
}

/** Looks like ListingCard, but links to the original ad. These homes have no score or page of their own. */
function HomeCard({ home, photo, onPhotoError, heading: Heading, source, place, kind, children }: {
  home: House | UmlandHome; photo: string | null; onPhotoError: PhotoErrorHandler; heading: 'h2' | 'h3';
  source: string; place: string; kind: string; children?: ReactNode;
}) {
  return <div className="flex h-full flex-col bg-white rounded-xl border border-[var(--rule)] overflow-hidden hover:border-neutral-400 motion-safe:hover:-translate-y-0.5 transition duration-200">
  <a href={home.url} target="_blank" rel="noopener noreferrer" data-provider className="group block grow">
    <div className="aspect-[16/10] overflow-hidden bg-neutral-100">
      {photo ? <ListingPhoto src={photo} onPhotoError={onPhotoError}
        className="w-full h-full object-cover motion-safe:transition-transform duration-500 motion-safe:group-hover:scale-[1.03]" />
        : <span className="grid h-full place-items-center text-sm text-neutral-600">No photo</span>}
    </div>
    <div className="p-5">
      <div className="flex items-center justify-between gap-2 text-sm text-neutral-600">
        <span>{source}</span><Arrow external />
      </div>
      <Heading lang="de" className="font-medium text-lg leading-tight line-clamp-2 mt-2 mb-3 break-words">{home.title}</Heading>
      <div className="text-2xl font-medium tracking-tight mb-1">{formatPrice(home.price_total)}</div>
      <div className="mb-2 text-sm text-neutral-600">{place}</div>
      <div className="flex items-center justify-between gap-2 text-sm text-neutral-600">
        <span>{kind} · {number.format(home.area_m2)} m²
          {home.rooms ? ` · ${number.format(home.rooms)} ${home.rooms === 1 ? 'room' : 'rooms'}` : ''}</span>
        <span className="text-xs font-medium bg-[var(--color-bg)] px-1.5 py-0.5 rounded">{home.postcode}</span>
      </div>
      {children && <div className="mt-3 pt-3 border-t border-neutral-200">{children}</div>}
    </div>
  </a>
  <div className="px-5 pb-5"><FavouriteButtons id={home.url} hide={false} /></div>
  </div>;
}

export function HouseCard({ house, onPhotoError }: { house: House; onPhotoError: PhotoErrorHandler }) {
  return <HomeCard home={house} photo={house.image_url} onPhotoError={onPhotoError} heading="h2" kind="House"
    source={SOURCE_LABELS[house.source] ?? house.source} place={districtName(Number(house.postcode))}>
      <p className="text-sm">{house.status || 'Move-in status not stated'} · U-Bahn walk unknown</p>
      <div className="mt-2"><TimeOnMarketBadge firstSeen={house.first_scraped_at} /></div>
    </HomeCard>;
}

export function HouseCards({ houses }: { houses: House[] }) {
  const { listings, onPhotoError } = useListingPhotos(houses);
  return <ul className={grid}>
    {listings.map(house => <li key={house.url}><HouseCard house={house} onPhotoError={onPhotoError} /></li>)}
  </ul>;
}

export function UmlandCards({ homes }: { homes: UmlandHome[] }) {
  const { listings, onPhotoError } = useListingPhotos(homes);
  return <ul className={grid}>
    {listings.map(home => <li key={home.url}>
      <HomeCard home={home} photo={home.image_url} onPhotoError={onPhotoError} heading="h3" source={SOURCE_LABELS.immo_sn}
        place={home.town} kind={home.kind === 'house' ? 'House' : 'Apartment'}>
        <div className="mb-1 text-xs text-neutral-600">Closest train station</div>
        <div className="flex items-baseline justify-between gap-2 text-sm font-medium text-neutral-900">
          <span className="min-w-0 break-words">{home.station}</span>
          <span className="whitespace-nowrap tabular-nums">{distance(home)}</span>
        </div>
        {home.prater.length > 0 && <div className="mt-1 text-xs text-neutral-600">Direct to Praterstern: {home.prater.join(', ')}</div>}
      </HomeCard>
    </li>)}
  </ul>;
}
