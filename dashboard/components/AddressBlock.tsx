'use client';

import React from 'react';
import { addressSource, entranceMapUrl, locationLabel } from '@/lib/location-label';
import { CoordinateSource, Coordinates } from '@/lib/types';

interface AddressBlockProps {
  address: string | null | undefined;
  bezirk: string | null | undefined;
  coordinateSource: CoordinateSource | undefined;
  coordinates: Coordinates | null | undefined;
  destLat?: number;
  destLon?: number;
  destName?: string;
  variant?: 'card' | 'detail';
}

export function AddressBlock({
  address, bezirk, coordinateSource, coordinates,
  destLat, destLon, destName, variant = 'card',
}: AddressBlockProps) {
  const isExact = coordinateSource === 'exact';
  const displayAddress = address || (bezirk ? `${bezirk} Wien` : null);
  const externalLink = isExact && coordinates
    ? destLat != null && destLon != null
      ? `https://www.google.com/maps/dir/?api=1&origin=${coordinates.lat},${coordinates.lon}&destination=${destLat},${destLon}&travelmode=transit`
      : entranceMapUrl(coordinates)
    : null;

  if (variant === 'card') {
    return (
      <div className={`text-sm font-medium mb-2 flex items-center gap-1 ${isExact ? 'text-emerald-700' : 'text-neutral-600'}`} data-testid="address-card">
        <svg className="w-3 h-3 shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M17.657 16.657L13.414 20.9a1.998 1.998 0 01-2.827 0l-4.244-4.243a8 8 0 1111.314 0z"/><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 11a3 3 0 11-6 0 3 3 0 016 0z"/></svg>
        <span className="truncate">{displayAddress}</span>
      </div>
    );
  }

  // detail variant
  return (
    <div className="rounded-md border border-gray-200 bg-gray-50 p-3" data-testid="address-detail">
      <div className="flex items-start gap-2">
        <svg className="w-4 h-4 text-emerald-700 mt-0.5 shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M17.657 16.657L13.414 20.9a1.998 1.998 0 01-2.827 0l-4.244-4.243a8 8 0 1111.314 0z"/><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 11a3 3 0 11-6 0 3 3 0 016 0z"/></svg>
        <div className="flex-1 min-w-0">
          <p className="text-sm font-medium text-gray-800 break-words">
            {displayAddress}
          </p>
          <p className="text-xs text-muted mt-0.5">
            <span className={isExact ? 'text-emerald-700' : 'text-neutral-600'}>
              {locationLabel[coordinateSource ?? 'none']}
              {(coordinateSource === 'publisher' || coordinateSource === 'street') && ' · Confirm the address'}
            </span>
            {isExact && coordinates && (
              <span className="text-gray-500 ml-2 font-mono">
                {coordinates.lat.toFixed(6)}, {coordinates.lon.toFixed(6)}
              </span>
            )}
          </p>
        </div>
      </div>
      {(isExact || coordinateSource === 'street') && (
        <a className="block mt-1 text-[11px] text-neutral-500 hover:underline" href={addressSource.href}>
          {addressSource.label}
        </a>
      )}
      {externalLink && (
        <a
          href={externalLink}
          target="_blank"
          rel="noopener noreferrer"
          className="mt-2 inline-flex items-center gap-1.5 text-xs font-medium text-blue-600 hover:underline"
          data-testid="directions-link"
        >
          <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 20l-7-7m0 0l7-7m-7 7h18"/></svg>
          {destLat != null && destLon != null ? `Get directions${destName ? ' to ' + destName : ''}` : 'View entrance on Google Maps'}
        </a>
      )}
    </div>
  );
}
