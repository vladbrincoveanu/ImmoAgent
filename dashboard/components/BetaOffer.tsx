'use client';

import { useEffect, useRef, useState } from 'react';
import { campaignSource } from '@/lib/campaign';
import { monthlyEuro } from '@/lib/site';

function source() {
  return campaignSource(new URLSearchParams(location.search).get('utm_source')) || 'direct';
}

export function BetaOffer({ checkout, remaining, compact = false, german: de = false }: {
  checkout: boolean; remaining: number | null; compact?: boolean; german?: boolean;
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
    <p className="beta-rate">
      <strong>{de ? `${monthlyEuro} €` : `€${monthlyEuro}`}</strong> {de ? 'pro Monat' : '/ month'}
    </p>
    {done ? <p className="beta-thanks" role="status">{de
      ? 'Du stehst auf der Warteliste. Wir schreiben dir, sobald ein Platz frei ist. Du hast kein Abo abgeschlossen.'
      : 'You’re on the waitlist. We’ll email you when a spot opens. You haven’t been charged.'}</p>
      : <form className="beta-form" onSubmit={async e => {
        e.preventDefault();
        if (busy) return;
        setBusy(true);
        setMessage('');
        const fields = Object.fromEntries(new FormData(e.currentTarget));
        try {
          const res = await fetch(wait ? '/api/upgrade' : '/api/beta/checkout', {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ ...fields, source: source(), ...(wait && de && { language: 'de' }) }),
          });
          const data = await res.json();
          if (!res.ok) {
            if (res.status === 409 || res.status === 503) setWait(true);
            if (de) {
              setMessage(res.status === 400 ? 'Bitte prüfe deine E-Mail-Adresse.'
                : !wait && [409, 503].includes(res.status) ? 'Das Abo ist gerade nicht verfügbar. Du kannst dich auf die Warteliste setzen lassen.'
                  : 'Bitte versuche es später erneut.');
            } else setMessage(data.error || 'Please try again.');
          } else if (wait) setDone(true);
          else { window.location.assign(data.url); return; }
        } catch { setMessage(de ? 'Verbindung fehlgeschlagen. Bitte versuche es erneut.' : 'Connection failed. Please try again.'); }
        setBusy(false);
      }}>
        {wait && <>
          <label><span className={compact ? 'sr-only' : undefined}>{de ? 'E-Mail-Adresse' : 'Email address'}</span><input name="email" type="email" required autoComplete="email" placeholder={de ? 'Deine E-Mail-Adresse' : 'Your email address'} maxLength={254} /></label>
          {!compact && <details>
            <summary>What would you like to find? (optional)</summary>
            <textarea name="interest" maxLength={320} aria-label="What would you like to find?" rows={2} placeholder="Compare co-op costs near the U3" />
          </details>}
        </>}
        <button className="beta-button" disabled={busy}>{de
          ? (busy ? 'Einen Moment…' : wait ? 'Zur Warteliste' : 'Abo starten')
          : (busy ? 'One moment…' : wait ? 'Join waitlist' : 'Subscribe to Pro')}</button>
        {message && <p role="alert">{message}</p>}
        <p className="fine">{wait
          ? (de ? 'Kostenlos und ohne Reservierung. Den MCP-Schlüssel bekommst du nach der Zahlung per E-Mail.' : 'Free waitlist. No spot reserved. We email your MCP key after payment.')
          : (de ? 'Nach der Zahlung bei Stripe kommt dein MCP-Schlüssel per E-Mail. Monatlich kündbar.' : 'We’ll email your MCP key after payment. Renews monthly via Stripe. Cancel in your account.')}{' '}
          <a className="underline" href={de ? '/legal?lang=de#privacy' : '/legal#privacy'}>{de ? 'Datenschutz' : 'Privacy'}</a>
          {' · '}<a className="underline" href={de ? '/legal?lang=de#terms' : '/legal#terms'}>{de ? 'Bedingungen' : 'Terms'}</a>
        </p>
      </form>}
  </div>;
}
