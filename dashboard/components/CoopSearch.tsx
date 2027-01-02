import type { ReactNode } from 'react';
import type { CoopSort } from '@/lib/coop-sort';
import { CoopForm, ResetCoop } from './CoopMemory';
import { DistrictSelect } from './DistrictSelect';
import { enabled } from '@/lib/shortlist/config';

export function CoopSearch({ transfers = false, q, bezirk, sort, maxLength, builders, filters, children }: {
  transfers?: boolean;
  q: string;
  bezirk: string;
  sort: CoopSort;
  maxLength: number;
  builders?: string[];
  filters?: Record<string, string | string[] | number | null>;
  children?: ReactNode;
}) {
  const prefix = transfers ? 'private-' : '';
  const feed = transfers ? 'transfers' : 'coop';
  const alert = new URLSearchParams({ feed: transfers ? 'private' : 'builder' });
  if (bezirk) alert.set('district', bezirk);
  if (q) alert.set('q', q);
  for (const [name, selected] of Object.entries(filters ?? {})) {
    for (const value of Array.isArray(selected) ? selected : [selected]) {
      if (value != null && value !== '') alert.append(name, String(value));
    }
  }
  return (
    <>
      <header className="coop-heading">
        <div>
          <h1>{transfers ? <>Private <span>co-op transfers</span></> : 'Co-op flats in Vienna'}</h1>
          <p>{transfers ? 'Vienna rentals from tenants on Willhaben.' : 'MyGEWO rentals with no purchase option.'}
            {enabled() && <> <a className="coop-pro" href={'/shortlist'+(bezirk ? '?district='+encodeURIComponent(bezirk) : '')}>Check my budget →</a></>}
          </p>
        </div>
        <a className="coop-pro coop-alert" href={'/alerts?' + alert} aria-label="Co-op alerts · Free">
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
            <path d="M5 10a7 7 0 0 1 14 0c0 5 2 5 2 7H3c0-2 2-2 2-7ZM10 21h4" />
          </svg>
          <span className="coop-alert-extra">Co-op alerts · Free</span>
          <span className="coop-alert-short">Alerts</span>
        </a>
        <nav className="coop-tabs" data-testid="coop-tabs" aria-label="Co-op feeds">
          <a data-testid="coop-tab-offers" href="/coop" aria-current={!transfers ? 'page' : undefined}>Developer offers</a>
          <a data-testid="coop-tab-private" href="/coop/private" aria-current={transfers ? 'page' : undefined}>Private transfers</a>
        </nav>
      </header>
      <CoopForm key={JSON.stringify([q, bezirk, sort, filters])} feed={feed} method="get" action={transfers ? '/coop/private' : '/coop'} className="coop-search" data-testid={transfers ? 'private-filters' : 'coop-filters'}>
        {sort !== 'newest' && <input type="hidden" name="sort" value={sort} />}
        <label className="coop-query">
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
            <circle cx="10" cy="10" r="7" /><path d="m15 15 6 6" />
          </svg>
          <input type="search" name="q" defaultValue={q} maxLength={maxLength}
            list={builders ? 'coop-builder-names' : undefined}
            placeholder=" "
            aria-label={transfers ? 'Search transfer ads by title, address or ad text' : 'Developer or street'}
            data-testid={prefix + 'filter-q'} />
          <span>{transfers ? 'Search transfer ads' : 'Developer or street'}</span>
          {builders && <datalist id="coop-builder-names">
            {builders.map(b => <option key={b} value={b} />)}
          </datalist>}
        </label>
        <label className="coop-district">
          <svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
            <path d="M20 10c0 5-8 12-8 12S4 15 4 10a8 8 0 1 1 16 0Z" /><circle cx="12" cy="10" r="2.75" />
          </svg>
          <DistrictSelect aria-label="District" name="bezirk" defaultValue={bezirk} data-testid={prefix + 'filter-bezirk'} />
        </label>
        {children}
        <div className="coop-actions">
          <button type="submit" data-testid={prefix + 'filter-apply'}>Search</button>
          <ResetCoop feed={feed} data-testid={prefix + 'filter-reset'}>Reset</ResetCoop>
        </div>
      </CoopForm>
    </>
  );
}
