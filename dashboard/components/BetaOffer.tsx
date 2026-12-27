'use client';

import { useState } from 'react';
import { monthlyEuro } from '@/lib/site';
import { offerSource, useOfferTracking } from './useOfferTracking';

export function BetaOffer({ checkout, remaining, compact = false, german: de = false }: {
  checkout: boolean; remaining: number | null; compact?: boolean; german?: boolean;
}) {
  const [wait, setWait] = useState(!checkout || remaining === 0);
  const { price, onClick } = useOfferTracking(wait ? 'waitlist' : 'subscribe');
  const [done, setDone] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const waitlistTerms = de ? 'Kostenlos und ohne Reservierung. Mit dem Eintrag schließt du kein Abo ab.'
    : compact ? 'Joining is free. It doesn’t reserve a spot or start a subscription.'
      : 'Free waitlist. No spot reserved. We email your MCP key after payment.';
  const terms = <p className="fine">
    {wait ? waitlistTerms : de
      ? 'Das Abo verlängert sich monatlich über Stripe. Du kannst im Konto kündigen. Nach der Zahlung bekommst du deinen MCP-Schlüssel per E-Mail.'
      : 'Renews monthly via Stripe. Cancel in your account. We’ll email your MCP key after payment.'}{' '}
    {!wait && <>{de ? 'Gesamtpreis inkl. etwaiger USt. ' : 'Total includes applicable VAT. '}
      <a className="underline" href="/withdraw">{de ? '14 Tage Widerrufsrecht' : '14-day withdrawal right'}</a> · </>}
    <a className="underline" href={de ? '/legal?lang=de#privacy' : '/legal#privacy'}>{de ? 'Datenschutz' : 'Privacy'}</a>
    {' · '}<a className="underline" href={de ? '/legal?lang=de#terms' : '/legal#terms'}>{de ? 'Bedingungen' : 'Terms'}</a>
  </p>;

  return <div id="access">
    <p className="beta-rate">
      <strong ref={price}>{de ? `${monthlyEuro} €` : `€${monthlyEuro}`}</strong> {de ? 'pro Monat' : '/ month'}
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
            body: JSON.stringify({ ...fields, source: offerSource(), ...(wait && de && { language: 'de' }) }),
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
        {compact && terms}
        {wait && <>
          <label><span className={compact ? 'sr-only' : undefined}>{de ? 'E-Mail-Adresse' : 'Email address'}</span><input name="email" type="email" required autoComplete="email" placeholder={de ? 'Deine E-Mail-Adresse' : 'Your email address'} maxLength={254} /></label>
          {!compact && <details>
            <summary>What would you like to find? (optional)</summary>
            <textarea name="interest" maxLength={320} aria-label="What would you like to find?" rows={2} placeholder="Find apartments for sale near the U3" />
          </details>}
        </>}
        <button className="beta-button" onClick={onClick} disabled={busy}>{de
          ? (busy ? 'Einen Moment…' : wait ? 'Zur Warteliste' : 'Abo starten')
          : (busy ? 'One moment…' : wait ? 'Join waitlist' : 'Subscribe to Pro')}</button>
        {message && <p role="alert">{message}</p>}
        {!compact && terms}
      </form>}
  </div>;
}
