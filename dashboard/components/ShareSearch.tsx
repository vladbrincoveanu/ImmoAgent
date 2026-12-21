'use client';

import { useEffect, useState } from 'react';
import type { Language } from '@/lib/coop-directory';
import { site } from '@/lib/site';
import { useRecordListing } from './AccountStatus';

const purchase = ['district', 'sources', 'max_price', 'min_rooms', 'min_area', 'min_year', 'commission_free',
  'include_indefinitely_rented', 'include_leasehold', 'include_price_on_request', 'min_energy_class', 'min_score', 'sort', 'below_avg_pct', 'genossenschaft'];
const coop = ['bezirk', 'q', 'bautraeger', 'rooms', 'area', 'rooms_min', 'rooms_max', 'area_min', 'area_max', 'rent', 'capital', 'feature'];

export function ShareSearch({ pathname, listing = false, directoryLanguage }: {
  pathname: string; listing?: boolean; directoryLanguage?: Language;
}) {
  const german = directoryLanguage === 'de';
  const [copied, setCopied] = useState(false);
  const record = useRecordListing();
  const shared = () => { if (listing) record(pathname.slice(pathname.lastIndexOf('/') + 1), 'shared'); };
  useEffect(() => {
    if (!copied) return;
    const timeout = setTimeout(() => setCopied(false), 2000);
    return () => clearTimeout(timeout);
  }, [copied]);

  if (!directoryLanguage && !listing && !['/dashboard', '/dashboard/map', '/coop', '/coop/private'].includes(pathname)) return null;
  const label = german ? 'Seite teilen' : directoryLanguage ? 'Share page' : listing ? 'Share listing' : 'Share search';
  const success = german ? 'Link kopiert' : 'Link copied';

  async function copy() {
    // Share the public alias even on a protected deployment. Keep commute
    // coordinates, personal financing, tokens and tracking parameters private.
    const url = new URL(pathname, site);
    const allowed = listing || directoryLanguage ? [] : pathname.startsWith('/coop') ? coop : purchase;
    for (const [name, value] of new URLSearchParams(window.location.search)) {
      if (value && allowed.includes(name)) url.searchParams.append(name, value);
    }
    // A phone's share sheet reaches chats directly. With a mouse, copying is one click.
    if (navigator.share && (directoryLanguage || window.matchMedia('(pointer: coarse)').matches)) {
      try {
        await navigator.share({ title: document.title, url: url.href });
        shared();
        return;
      } catch (error) {
        if (error instanceof Error && error.name === 'AbortError') return;
      }
    }
    try {
      await navigator.clipboard.writeText(url.href);
      setCopied(true);
      shared();
    } catch {
      window.prompt(german ? 'Seitenlink kopieren' : 'Copy public link', url.href);
    }
  }

  return (
    <button type="button" className="share-search" onClick={copy} title={label}
      aria-label={copied ? success : label} aria-live="polite">
      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor"
        strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d={copied ? 'M4 13l5 5L20 6' : 'M10 13a5 5 0 0 0 7.5.5l3-3a5 5 0 0 0-7-7L12 5m2 6a5 5 0 0 0-7.5-.5l-3 3a5 5 0 0 0 7 7L12 19'} />
      </svg>
      {german ? copied ? 'Kopiert' : 'Teilen' : copied ? 'Copied' : 'Share'}
    </button>
  );
}
