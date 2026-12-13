import type { ReactNode } from 'react';

export function CoopSearch({ transfers = false, q, bezirk, districts, maxLength, builders, children }: {
  transfers?: boolean;
  q: string;
  bezirk: string;
  districts: string[];
  maxLength: number;
  builders?: string[];
  children?: ReactNode;
}) {
  const prefix = transfers ? 'private-' : '';
  return (
    <>
      <header className="coop-heading">
        <div>
          <h1>{transfers ? 'Private co-op transfers' : 'Co-op flats'}</h1>
          <p>{transfers ? 'Vienna rentals offered by outgoing tenants on Willhaben.' : 'Vienna rentals from MyGEWO with no purchase option.'}</p>
        </div>
        <a className="coop-pro" href={'/alerts?feed=' + (transfers ? 'private' : 'builder') +
          (bezirk ? '&district=' + encodeURIComponent(bezirk) : '')}>
          <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
            <path d="M5 10a7 7 0 0 1 14 0c0 5 2 5 2 7H3c0-2 2-2 2-7ZM10 21h4" />
          </svg>
          Co-op alerts · Pro
        </a>
        <nav className="coop-tabs" data-testid="coop-tabs" aria-label="Co-op feeds">
          <a data-testid="coop-tab-offers" href="/coop" aria-current={!transfers ? 'page' : undefined}>Developer offers</a>
          <a data-testid="coop-tab-private" href="/coop/private" aria-current={transfers ? 'page' : undefined}>Private transfers</a>
        </nav>
      </header>
      <form method="get" className="coop-search" data-testid={transfers ? 'private-filters' : 'coop-filters'}>
        <label className="coop-query">
          <span>{transfers ? 'Title, address or ad text' : 'Developer or address'}</span>
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
            <circle cx="10" cy="10" r="7" /><path d="m15 15 6 6" />
          </svg>
          <input type="search" name="q" defaultValue={q} maxLength={maxLength}
            list={builders ? 'coop-builder-names' : undefined}
            placeholder={transfers ? 'e.g. Nachmieter' : 'e.g. OEVW'}
            aria-label={transfers ? 'Search title, address or ad text' : 'Search developer or address'}
            data-testid={`${prefix}filter-q`} />
          {builders && <datalist id="coop-builder-names">
            {builders.map(b => <option key={b} value={b} />)}
          </datalist>}
        </label>
        <label className="coop-district">
          <span>District</span>
          <select aria-label="District" name="bezirk" defaultValue={bezirk} data-testid={`${prefix}filter-bezirk`}>
            <option value="">All districts</option>
            {bezirk && !districts.includes(bezirk) && <option value={bezirk}>{bezirk}</option>}
            {districts.map(d => <option key={d} value={d}>{d}</option>)}
          </select>
        </label>
        {children}
        <div className="coop-actions">
          <button type="submit" data-testid={`${prefix}filter-apply`}>Search</button>
          <a href={transfers ? '/coop/private' : '/coop'} data-testid={`${prefix}filter-reset`}>Reset</a>
        </div>
      </form>
    </>
  );
}
