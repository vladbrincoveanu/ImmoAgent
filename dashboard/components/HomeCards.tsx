'use client';

import type { ReactNode } from 'react';
import { districts } from '@/lib/district-names';
import type { UmlandHome } from '@/lib/umland';
import type { House } from '@/lib/vienna-houses';
import { SOURCE_LABELS, formatPrice } from '@/lib/utils';
import { Arrow } from './Arrow';
import { ListingPhoto, useListingPhotos } from './ListingPhoto';

const number = new Intl.NumberFormat('en-GB', { maximumFractionDigits: 1 });
const districtName = (postcode: number) => districts[Math.floor(postcode / 10) % 100 - 1];

function distance({ exact, km }: UmlandHome) {
  if (!exact) return `About ${km} km`;
  return km < 1 ? `${Math.max(50, Math.round(km * 20) * 50)} m` : `${number.format(km)} km`;
}

/** Looks like ListingCard, but links to the original ad. These homes have no score or page of their own. */
function HomeCards<T extends House | UmlandHome>({ homes, source, place, kind, children }: {
  homes: T[]; source: (home: T) => string; place: (home: T) => string;
  kind?: (home: T) => string; children?: (home: T) => ReactNode;
}) {
  const { listings, onPhotoError } = useListingPhotos<House | UmlandHome>(homes);
  return <ul className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
    {homes.map((home, i) => {
      const photo = listings[i].image_url;
      return <li key={home.url}>
        <a href={home.url} target="_blank" rel="noopener noreferrer" data-provider
          className="group listing-card block h-full bg-white rounded-xl border border-[var(--rule)] overflow-hidden hover:border-neutral-400 motion-safe:hover:-translate-y-0.5 transition duration-200">
          <div className="aspect-[16/10] overflow-hidden bg-neutral-100">
            {photo ? <ListingPhoto src={photo} onPhotoError={onPhotoError}
              className="w-full h-full object-cover motion-safe:transition-transform duration-500 motion-safe:group-hover:scale-[1.03]" />
              : <span className="grid h-full place-items-center text-sm text-neutral-600">No photo</span>}
          </div>
          <div className="p-5">
            <div className="flex items-center justify-between gap-2 text-sm text-neutral-600">
              <span>{source(home)}</span><Arrow external />
            </div>
            <h3 lang="de" className="font-medium text-lg leading-tight line-clamp-2 mt-2 mb-3 break-words">{home.title}</h3>
            <div className="text-2xl font-medium tracking-tight mb-1">{formatPrice(home.price_total)}</div>
            <div className="mb-2 text-sm text-neutral-600">{place(home)}</div>
            <div className="flex items-center justify-between gap-2 text-sm text-neutral-600">
              <span>{kind && kind(home) + ' · '}{number.format(home.area_m2)} m²
                {home.rooms ? ` · ${number.format(home.rooms)} ${home.rooms === 1 ? 'room' : 'rooms'}` : ''}</span>
              <span className="text-xs font-medium bg-[var(--color-bg)] px-1.5 py-0.5 rounded">{home.postcode}</span>
            </div>
            {children && <div className="mt-3 pt-3 border-t border-neutral-200">{children(home)}</div>}
          </div>
        </a>
      </li>;
    })}
  </ul>;
}

export function HouseCards({ houses }: { houses: House[] }) {
  return <HomeCards homes={houses} source={house => SOURCE_LABELS[house.source] ?? house.source}
    place={house => districtName(Number(house.postcode))} />;
}

export function UmlandCards({ homes }: { homes: UmlandHome[] }) {
  return <HomeCards homes={homes} source={() => SOURCE_LABELS.immo_sn} place={home => home.town}
    kind={home => home.kind === 'house' ? 'House' : 'Apartment'}>
    {home => <>
      <div className="mb-1 text-xs text-neutral-600">Closest train station</div>
      <div className="flex items-baseline justify-between gap-2 text-sm font-medium text-neutral-900">
        <span className="min-w-0 break-words">{home.station}</span>
        <span className="whitespace-nowrap tabular-nums">{distance(home)}</span>
      </div>
      {home.prater.length > 0 && <div className="mt-1 text-xs text-neutral-600">Direct to Praterstern: {home.prater.join(', ')}</div>}
    </>}
  </HomeCards>;
}
