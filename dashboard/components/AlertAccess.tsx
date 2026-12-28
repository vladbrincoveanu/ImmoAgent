'use client';

import { useRef, useState } from 'react';
import { proName } from '@/lib/site';
import { describeFilters, editSearch, rememberSearch, sampleDetails, type AlertFilters } from '@/lib/coop-alert';
import { MAX_SAVED_ALERTS } from '@/lib/coop-limits';
import { districts } from '@/lib/district-names';
import { BetaOffer } from './BetaOffer';
import { FreeAlert } from './FreeAlert';
import { useProfilePro } from './AccountStatus';
import { useOfferTracking } from './useOfferTracking';

export function AlertAccess({ onAccess, filters, transfers, offer }: {
  onAccess: () => void;
  filters: AlertFilters;
  transfers: boolean;
  offer: { checkout: boolean; remaining: number | null };
}) {
  const { price, onClick } = useOfferTracking('explore');
  const { district, ...criteria } = filters;
  const summary = describeFilters(criteria);
  const location = district ? district + ' ' + districts[(Number(district) - 1010) / 10] : 'all Vienna';
  const { rooms, area, rent, funds } = sampleDetails(filters);
  return <main className="wrap beta alert-access" id="top" tabIndex={-1} data-testid="alerts-locked">
    <header>
      <h1>Vienna co-op alerts</h1>
      <a className="beta-link" href={editSearch(filters, transfers)}>Edit search</a>
    </header>
    <p className="mb-4 text-base">One co-op alert is free. Pro adds Telegram. <SaleAlertLink /></p>
    <div className="alert-columns">
      <section data-testid="alert-summary" aria-labelledby="alert-about">
        <h2 id="alert-about">Alert me about</h2>
        <p>{transfers ? 'Private transfers' : 'Developer offers'} in {location}</p>
        {summary && <p className="alert-criteria">{summary}</p>}
        <FreeAlert filters={filters} transfers={transfers} />
        <figure className="alert-example">
          <figcaption>
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" aria-hidden="true">
              <rect x="2" y="5" width="20" height="14" rx="2" /><path d="m3 6 9 7 9-7" />
            </svg>
            Sample email
          </figcaption>
          <div lang="de-AT">
            <strong>Neue passende Wohnungsanzeige</strong>
            <div>Beispielgasse 8, {district || '1020'} Wien</div>
            <div>{[rooms != null && rooms + ' Zimmer', area != null && area + ' m²', rent != null && '€' + rent + ' Miete'].filter(Boolean).join(' · ')}</div>
            {funds != null && <div>Finanzierungsbeitrag: {funds} €</div>}
          </div>
          <small>Real alerts link to the original {transfers ? 'Willhaben ad' : 'offer'}.</small>
        </figure>
      </section>
      <section className="alert-plan" onSubmitCapture={rememberSearch}>
        <h2>{proName}</h2>
        <p>Get alerts on Telegram, save up to {MAX_SAVED_ALERTS} searches and connect your AI assistant.</p>
        <BetaOffer {...offer} compact />
        <a className="beta-link" href="/mcp#access" onClick={event => { rememberSearch(); onClick(event); }}>
          <span ref={price}>Explore Pro</span>
        </a>
      </section>
    </div>
    <section className="alert-member">
      <div>
        <h2>Already a member?</h2>
        <a href="/mcp/account" className="beta-link" onClick={rememberSearch}>Claim your keys after checkout</a>
      </div>
      <MemberSignIn onAccess={onAccess} label="Open my alerts" />
    </section>
  </main>;
}

export function MemberSignIn({ onAccess, label, market = false }: { onAccess: () => void; label: string; market?: boolean }) {
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');

  async function signIn(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || !input.current) return;
    // The unnamed input keeps keys out of native submissions before hydration.
    const key = input.current.value.trim();
    event.currentTarget.reset();
    setBusy(true);
    setProblem('');
    try {
      const headers = { Authorization: 'Bearer ' + key };
      const res = market && (key.startsWith('immo_market_') || key.startsWith('immo_mcp_'))
        ? await fetch('/api/stats/market', { method: 'POST', headers })
        : await fetch('/api/beta/account', {
            method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' },
            body: JSON.stringify({ action: 'alerts' }),
          });
      if (res.ok) onAccess();
      else setProblem((await res.json()).error || 'Sign-in failed.');
    } catch { setProblem('Could not sign in. Please try again.'); }
    finally { setBusy(false); }
  }

  return <form className="beta-form" method="post" aria-label={label} onSubmit={signIn}>
    <label>{market ? 'Management key, Market key or MCP key' : 'Management key'}
      <input ref={input} type="password" required autoComplete="off" placeholder={market ? 'Paste your key' : 'immo_owner_…'} />
    </label>
    <button className="bg-[var(--p-ink)] rounded-lg text-[var(--p-bg)] py-3" disabled={busy}>{busy ? 'Signing in…' : label}</button>
    {problem && <div role="alert">{problem}</div>}
    <noscript>Enable JavaScript to sign in securely.</noscript>
  </form>;
}

export function SignOut() {
  const [failed, setFailed] = useState(false);
  if (useProfilePro()) return <a className="underline underline-offset-4" href="/account">Manage profile</a>;
  async function signOut() {
    try {
      // A Market cookie is only sent to the report endpoint, never to the account API.
      const [member, market] = await Promise.all([
        fetch('/api/beta/account', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'signout' }),
        }),
        fetch('/api/stats/market', { method: 'DELETE' }),
      ]);
      if (!member.ok || !market.ok) throw new Error();
      window.location.reload();
    } catch { setFailed(true); }
  }

  return <span>
    <button type="button" className="underline underline-offset-4" onClick={signOut}>Sign out</button>
    {failed && <span role="alert"> Could not sign out. Please try again.</span>}
  </span>;
}

export function SaleAlertLink() {
  return <><a className="underline" href="/dashboard">Save a search</a> and choose “Get daily email” for free alerts on new homes for sale.</>;
}
