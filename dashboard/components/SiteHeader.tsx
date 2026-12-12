'use client';

import Link from 'next/link';
import { usePathname, useSearchParams } from 'next/navigation';
import { Suspense, useRef, useState } from 'react';
import { filtersFromParams, paramsFromFilters } from '@/lib/filters';

const pages = [
  { href: '/dashboard', label: 'Listings' },
  { href: '/dashboard/map', label: 'Map' },
  { href: '/coop', label: 'Co-op' },
];

function PageLinks({ pathname, close, query = '' }: { pathname: string; close: () => void; query?: string }) {
  return pages.map(({ href, label }) => (
    <Link key={href} href={query && href.startsWith('/dashboard') ? `${href}?${query}` : href} onClick={close}
      aria-current={pathname === href || (href === '/coop' && pathname.startsWith('/coop/')) ? 'page' : undefined}>
      {label}
    </Link>
  ));
}

function SearchLinks({ pathname, close }: { pathname: string; close: () => void }) {
  const filters = filtersFromParams(useSearchParams());
  return <PageLinks pathname={pathname} close={close} query={paramsFromFilters(filters).toString()} />;
}

export function SiteHeader() {
  const pathname = usePathname();
  const [open, setOpen] = useState(false);
  const toggle = useRef<HTMLButtonElement>(null);

  function close() {
    setOpen(false);
  }

  return (
    <header className="nav site-header" onKeyDown={(event) => {
      if (open && event.key === 'Escape') {
        close();
        toggle.current?.focus();
      }
    }} onBlur={(event) => {
      if (!event.currentTarget.contains(event.relatedTarget)) close();
    }}>
      <div className="wrap">
        <a className="skip-link" href="#top" onClick={close}>Skip to content</a>
        <Link className="wordmark" href="/" onClick={close}>
          <svg width="32" height="32" viewBox="0 0 32 32" fill="currentColor" aria-hidden="true">
            <path d="M1 12 13 3v26H1zm15-9 7 5.25V29h-7zm10 7.5 5 3.75V29h-5z" />
          </svg>
          ImmoScouter
        </Link>
        <button ref={toggle} type="button" className="nav__toggle" aria-expanded={open}
          aria-controls="site-links" aria-label={open ? 'Close menu' : 'Open menu'}
          onClick={() => setOpen(!open)}>
          <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
            <path d={open ? 'M5 5l14 14M5 19 19 5' : 'M2 8h20M2 16h20'} />
          </svg>
        </button>
        <nav id="site-links" aria-label="Main" data-open={open}>
          {pathname === '/dashboard' || pathname === '/dashboard/map' ? (
            <Suspense fallback={<PageLinks pathname={pathname} close={close} />}>
              <SearchLinks pathname={pathname} close={close} />
            </Suspense>
          ) : <PageLinks pathname={pathname} close={close} />}
        </nav>
        <Link className="site-alerts" href="/alerts" onClick={close}
          aria-current={pathname === '/alerts' ? 'page' : undefined}>
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M5 10a7 7 0 0 1 14 0c0 5 2 5 2 7H3c0-2 2-2 2-7ZM10 21h4" />
          </svg>
          Alerts
        </Link>
      </div>
    </header>
  );
}
