'use client';

import { useRef, useState } from 'react';
import { proName } from '@/lib/site';
import { describeFilters, rememberSearch, type AlertFilters } from '@/lib/coop-alert';
import { BetaOffer } from './BetaOffer';
import { useProfilePro } from './AccountStatus';
import { useOfferTracking } from './useOfferTracking';

export function AlertAccess({ onAccess, filters, transfers, offer }: {
  onAccess: () => void;
  filters: AlertFilters;
  transfers: boolean;
  offer: { checkout: boolean; remaining: number | null };
}) {
  const { price, onClick } = useOfferTracking('explore');
  const summary = describeFilters(filters);
  return <main className="wrap beta manage" id="top" tabIndex={-1} data-testid="alerts-locked">
    <p className="font-medium">{proName}</p>
    <h1>Co-op alerts<span>.</span></h1>
    <div data-testid="alert-summary" className="mb-7">
      <strong>Alert me about</strong>
      <div>{transfers ? 'Private transfers' : 'Developer offers'} · {summary || 'All Vienna'}</div>
    </div>
    <div className="grid gap-6 sm:grid-cols-2 items-start">
      <div onSubmitCapture={rememberSearch}>
        <p>Get new matches by email or Telegram. Choose where to send them after you subscribe.</p>
        <BetaOffer {...offer} compact />
        <a className="beta-link" href="/mcp#access" onClick={event => { rememberSearch(); onClick(event); }}>
          <span ref={price}>Explore Pro</span>
        </a>
      </div>
      <figure className="market-sample">
        <figcaption>Sample email</figcaption>
        <div lang="de-AT" className="mt-4 text-base">
          <strong>Neue passende Wohnungsanzeige</strong>
          <div className="mt-3">Beispielgasse 8, {filters.district || '1020'} Wien</div>
          <div>3 Zimmer · 65 m² · €890 Miete</div>
          <div>Finanzierungsbeitrag: 0 €</div>
          <div className="mt-3 underline underline-offset-4">{transfers ? 'Willhaben-Inserat' : 'Zum Anbieter'}</div>
        </div>
        <small className="block mt-4">Illustrative example. Each alert links to the original offer.</small>
      </figure>
    </div>
    <h2>Already a member?</h2>
    <MemberSignIn onAccess={onAccess} label="Open my alerts" />
    <a href="/mcp/account" className="beta-link" onClick={rememberSearch}>Claim your keys after checkout</a>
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
