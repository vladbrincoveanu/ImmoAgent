'use client';

import { brand, showLocation } from '@/lib/site';
import { priceCuts } from '@/lib/price-cut-paths';
import { directory } from '@/lib/coop-directory';
import { AccountLink, useProfileAdmin, useProfilePro } from './AccountStatus';
import Link from 'next/link';
import { ThemeToggle } from './ThemeToggle';
import { usePathname, useSearchParams } from 'next/navigation';
import { Suspense, useRef, useState } from 'react';
import { campaignLink } from '@/lib/campaign';
import { filtersFromParams, paramsFromFilters } from '@/lib/filters';

const pages = [
  { href: '/dashboard', label: 'Listings', german: 'Kaufen', icon: 'M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z' },
  { href: '/dashboard/location', label: 'Location', german: 'Lage', icon: 'M20 10c0 5-8 12-8 12S4 15 4 10a8 8 0 1 1 16 0ZM15 10a3 3 0 1 1-6 0 3 3 0 1 1 6 0Z' },
  { href: priceCuts.en, label: 'Price cuts', german: 'Preissenkungen', icon: 'M3 5l7 7 4-4 7 9m-7 0h7v-7' },
  { href: '/dashboard/taken', label: 'Market', german: 'Markt', icon: 'M3 19h18M5 15v-4m7 4V5m7 10V8' },
  { href: '/dashboard/favourites', label: 'Favourites', german: 'Favoriten', icon: 'M12 20.5C5.5 16 3 12.6 3 8.9A4.9 4.9 0 0 1 12 6.2a4.9 4.9 0 0 1 9 2.7c0 3.7-2.5 7.1-9 11.6Z' },
  { href: '/coop', label: 'Co-op', german: 'Mieten', icon: 'M3 21V5l10-2v18M13 9l8 2v10M2 21h20M7 8h2M7 12h2M7 16h2M17 14h1M17 17h1' },
].filter(({ href }) => showLocation || href !== '/dashboard/location');

function PageLinks({ pathname, close, query = '' }: { pathname: string; close: () => void; query?: string }) {
  const de = pathname === '/de' || pathname.startsWith('/de/');
  const district = new URLSearchParams(query).get('district');
  function destination(href: string) {
    if (href === priceCuts.en) return (de ? priceCuts.de : priceCuts.en) + (district ? '?district=' + encodeURIComponent(district) : '');
    if (de && href === '/coop') return directory.de;
    if (district && href === '/dashboard/taken') return href + '?district=' + encodeURIComponent(district);
    // The co-op map's price is a rent. Listings brings back the remembered purchase search instead.
    if (query && href === '/dashboard' && !query.includes('genossenschaft=true')) return href + '?' + query;
    return href;
  }
  return pages.map(({ href, label, german, icon }) => (
    <Link key={href} prefetch={href === '/dashboard/location' ? false : undefined}
      href={destination(href)} onClick={close}
      aria-current={pathname === href || (href === priceCuts.en && pathname === priceCuts.de) || (href === '/dashboard' && pathname === '/dashboard/map') || (href === '/coop' && (pathname.startsWith('/coop/') || pathname.startsWith(directory.de))) ? 'page' : undefined}>
      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor"
        strokeWidth="1.7" strokeLinejoin="round" strokeLinecap="round" aria-hidden="true">
        <path d={icon} />
      </svg>
      {de ? german : label}
    </Link>
  ));
}

function SearchLinks({ pathname, close }: { pathname: string; close: () => void }) {
  const filters = filtersFromParams(useSearchParams(), pathname);
  return <PageLinks pathname={pathname} close={close} query={paramsFromFilters(filters).toString()} />;
}

export function SiteHeader() {
  const pathname = usePathname();
  const de = pathname === '/de' || pathname.startsWith('/de/');
  const [open, setOpen] = useState(false);
  const toggle = useRef<HTMLButtonElement>(null);
  const admin = useProfileAdmin();

  function close() {
    setOpen(false);
  }

  return (
    <header lang={de ? 'de-AT' : 'en'} className="nav site-header" onKeyDown={(event) => {
      if (open && event.key === 'Escape') {
        close();
        toggle.current?.focus();
      }
    }} onBlur={(event) => {
      if (!event.currentTarget.contains(event.relatedTarget)) close();
    }}>
      <div className="wrap">
        <a className="skip-link" href="#top" onClick={close}>{de ? 'Zum Inhalt' : 'Skip to content'}</a>
        <Link className="wordmark" href={de ? '/de' : '/'} onClick={close}>
          <svg width="32" height="32" viewBox="0 0 32 32" fill="currentColor" aria-hidden="true">
            <path d="M1 12 13 3v26H1zm15-9 7 5.25V29h-7zm10 7.5 5 3.75V29h-5z" />
          </svg>
          {brand}
        </Link>
        <button ref={toggle} type="button" className="nav__toggle" aria-expanded={open}
          aria-controls="site-links" aria-label={de ? (open ? 'Menü schließen' : 'Menü öffnen') : (open ? 'Close menu' : 'Open menu')}
          onClick={() => setOpen(!open)}>
          <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
            <path d={open ? 'M5 5l14 14M5 19 19 5' : 'M2 8h20M2 16h20'} />
          </svg>
        </button>
        <nav id="site-links" aria-label={de ? 'Hauptmenü' : 'Main'} data-open={open}>
          {pathname === '/dashboard' || pathname === '/dashboard/map' ? (
            <Suspense fallback={<PageLinks pathname={pathname} close={close} />}>
              <SearchLinks pathname={pathname} close={close} />
            </Suspense>
          ) : <PageLinks pathname={pathname} close={close} />}
          {admin && <Link href="/admin" onClick={close} aria-current={pathname.startsWith('/admin') ? 'page' : undefined}>Admin</Link>}
          <AccountLink de={de} close={close} />
        </nav>
        <div className="nav-actions">
          <ThemeToggle german={de} />
          <Suspense fallback={<ProLink href="/mcp" close={close} />}>
            <CampaignProLink close={close} />
          </Suspense>
        </div>
      </div>
    </header>
  );
}

function CampaignProLink({ close }: { close: () => void }) {
  const params = useSearchParams();
  return <ProLink href={campaignLink('/mcp', params.get('utm_source'))} close={close} />;
}

function ProLink({ href, close }: { href: string; close: () => void }) {
  const pathname = usePathname();
  const de = pathname === '/de' || pathname.startsWith('/de/');
  const active = useProfilePro();
  return (
    <Link className="site-alerts" href={active ? '/alerts' : href}
      aria-label={active ? (de ? 'Meine Suchaufträge' : 'My alerts') : (de ? 'Pro Suchaufträge und MCP' : 'Pro alerts and MCP')} onClick={close}
      aria-current={pathname === '/alerts' || (!active && pathname === '/mcp') ? 'page' : undefined}>
      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M5 10a7 7 0 0 1 14 0c0 5 2 5 2 7H3c0-2 2-2 2-7ZM10 21h4" />
      </svg>
      {active ? <span>{de ? 'Alarme' : 'My alerts'}</span>
        : <span>Pro<span className="nav-pro-label"> · {de ? 'Alarm' : 'Alerts'} &amp; MCP</span></span>}
    </Link>
  );
}
