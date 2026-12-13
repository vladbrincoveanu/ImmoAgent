'use client';

import { useEffect, useRef, useState } from 'react';
import { capacity, monthlyEuro } from '@/lib/site';

function source() {
  const value = new URLSearchParams(location.search).get('utm_source') ?? '';
  return /^[a-z0-9_-]{1,48}$/i.test(value) ? value.toLowerCase() : 'direct';
}

export function BetaOffer({ checkout, remaining, compact = false }: {
  checkout: boolean; remaining: number | null; compact?: boolean;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [wait, setWait] = useState(!checkout || remaining === 0);
  const [done, setDone] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');

  useEffect(() => {
    if (!ref.current) return;
    const observer = new IntersectionObserver(([entry]) => {
      if (!entry.isIntersecting) return;
      observer.disconnect();
      void fetch('/api/beta/view', { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ source: source() }), keepalive: true }).catch(() => {});
    });
    observer.observe(ref.current);
    return () => observer.disconnect();
  }, []);

  return <div id="access" ref={ref}>
    <p className="beta-rate"><strong>€{monthlyEuro}</strong> / month <span>·</span> {remaining === null ? `${capacity} paid beta spots` : `${remaining} of ${capacity} spots available`}</p>
    {done ? <p className="beta-thanks" role="status">You’re on the waitlist. We’ll email you when a spot opens. You haven’t been charged.</p>
      : <form className="beta-form" onSubmit={async e => {
        e.preventDefault();
        if (busy) return;
        setBusy(true);
        setMessage('');
        const fields = Object.fromEntries(new FormData(e.currentTarget));
        try {
          const res = await fetch(wait ? '/api/upgrade' : '/api/beta/checkout', {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ ...fields, source: source() }),
          });
          const data = await res.json();
          if (!res.ok) {
            if (res.status === 409 || res.status === 503) setWait(true);
            setMessage(data.error || 'Please try again.');
          } else if (wait) setDone(true);
          else { window.location.assign(data.url); return; }
        } catch { setMessage('Connection failed. Please try again.'); }
        setBusy(false);
      }}>
        {wait && <>
          <label><span className={compact ? 'sr-only' : undefined}>Email address</span><input name="email" type="email" required autoComplete="email" placeholder="you@example.com" maxLength={254} /></label>
          {!compact && <details>
            <summary>What would you like to analyze? (optional)</summary>
            <textarea name="interest" maxLength={320} aria-label="What would you like to analyze?" rows={2} placeholder="Compare co-op costs near the U3" />
          </details>}
        </>}
        <button className="beta-button" disabled={busy}>{busy ? 'One moment…' : wait ? (compact ? 'Join waitlist' : 'Join the beta waitlist') : 'Get a beta spot'}</button>
        {message && <p role="alert">{message}</p>}
        <p className="fine">{wait
          ? 'No charge or reservation. We’ll only email you about beta access.'
          : 'Pay now for beta access. Renews monthly via Stripe. Cancel in your account.'}</p>
      </form>}
  </div>;
}
