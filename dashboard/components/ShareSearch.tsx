'use client';

import { useEffect, useState } from 'react';
import { site } from '@/lib/site';

const purchase = ['district', 'sources', 'max_price', 'min_rooms', 'min_area', 'min_year', 'commission_free',
  'include_indefinitely_rented', 'include_leasehold', 'include_price_on_request', 'min_energy_class', 'min_score', 'sort', 'below_avg_pct', 'genossenschaft'];
const coop = ['bezirk', 'q', 'bautraeger', 'rooms', 'area', 'rooms_min', 'rooms_max', 'area_min', 'area_max', 'rent', 'capital', 'feature'];

export function ShareSearch({ pathname, listing = false }: { pathname: string; listing?: boolean }) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timeout = setTimeout(() => setCopied(false), 2000);
    return () => clearTimeout(timeout);
  }, [copied]);

  if (!listing && !['/dashboard', '/dashboard/map', '/coop', '/coop/private'].includes(pathname)) return null;

  async function copy() {
    // Share the public alias even on a protected deployment. Keep commute
    // coordinates, personal financing, tokens and tracking parameters private.
    const url = new URL(pathname, site);
    const allowed = listing ? [] : pathname.startsWith('/coop') ? coop : purchase;
    for (const [name, value] of new URLSearchParams(window.location.search)) {
      if (value && allowed.includes(name)) url.searchParams.append(name, value);
    }
    try {
      await navigator.clipboard.writeText(url.href);
      setCopied(true);
    } catch {
      window.prompt('Copy public link', url.href);
    }
  }

  return (
    <button type="button" className="share-search" onClick={copy} title="Copy public link"
      aria-label={copied ? 'Link copied' : 'Copy public link'} aria-live="polite">
      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor"
        strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d={copied ? 'M4 13l5 5L20 6' : 'M10 13a5 5 0 0 0 7.5.5l3-3a5 5 0 0 0-7-7L12 5m2 6a5 5 0 0 0-7.5-.5l-3 3a5 5 0 0 0 7 7L12 19'} />
      </svg>
      {copied ? 'Copied' : 'Share'}
    </button>
  );
}
