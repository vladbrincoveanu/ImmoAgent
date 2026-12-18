'use client';

import { useRef, useState } from 'react';
import { monthlyEuro } from '@/lib/site';

export function AlertAccess({ onAccess }: { onAccess: () => void }) {
  return <main className="wrap beta manage" id="top" tabIndex={-1} data-testid="alerts-locked">
    <p className="font-medium">ImmoScouter Pro</p>
    <h1>Co-op alerts<span>.</span></h1>
    <p>Get new developer rentals or private transfers by email or Telegram. Pro includes MCP search for €{monthlyEuro}/month.</p>
    <a className="beta-button" href="/mcp#access">Explore Pro</a>
    <h2>Already a member?</h2>
    <MemberSignIn onAccess={onAccess} label="Open my alerts" />
    <a href="/mcp/account" className="beta-link">Claim your keys after checkout</a>
  </main>;
}

export function MemberSignIn({ onAccess, label, market = false }: { onAccess: () => void; label: string; market?: boolean }) {
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  return <form className="beta-form" method="post" aria-label={label} onSubmit={async event => {
      event.preventDefault();
      if (busy || !input.current) return;
      // The unnamed input keeps credentials out of native submissions before hydration.
      const key = input.current.value.trim();
      event.currentTarget.reset();
      setBusy(true);
      setProblem('');
      try {
        const headers = { Authorization: 'Bearer ' + key };
        const res = market && key.startsWith('immo_market_')
          ? await fetch('/api/stats/market', { method: 'POST', headers })
          : await fetch('/api/beta/account', {
              method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' },
              body: JSON.stringify({ action: 'alerts' }),
            });
        if (res.ok) onAccess();
        else setProblem((await res.json()).error || 'Sign-in failed.');
      } catch { setProblem('Could not sign in. Please try again.'); }
      finally { setBusy(false); }
    }}>
      <label>{market ? 'Management key or Market key' : 'Management key'}
        <input ref={input} type="password" required autoComplete="off" placeholder={market ? 'Paste your key' : 'immo_owner_…'} />
      </label>
      <button className="bg-neutral-900 rounded-lg text-white py-3" disabled={busy}>{busy ? 'Signing in…' : label}</button>
      {problem && <div role="alert">{problem}</div>}
      <noscript>Enable JavaScript to sign in securely.</noscript>
    </form>;
}
