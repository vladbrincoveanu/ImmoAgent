'use client';

import { useState } from 'react';
import { MAX_CONTRIBUTION_EUR } from '@/lib/coop-limits';
import type { AlertFilters } from '@/lib/coop-alert';

/** One co-op search by email, without an account. `limits` lets the reader set a budget here. */
export function FreeAlert({ filters, transfers = false, limits = false, german: de = false }: {
  filters: AlertFilters; transfers?: boolean; limits?: boolean; german?: boolean;
}) {
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const [message, setMessage] = useState('');

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const { email, ...budget } = Object.fromEntries(new FormData(event.currentTarget));
    setBusy(true);
    setMessage('');
    try {
      const res = await fetch('/api/saved-searches/alert', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, kind: transfers ? 'coop_private' : 'mygewo',
          filters: { ...filters, ...budget }, language: de ? 'de' : 'en' }),
      });
      const data = await res.json();
      setDone(res.ok);
      setMessage(res.ok ? data.message : de && res.status === 400 ? 'Bitte prüfe deine Angaben.' : data.error);
    } catch {
      setMessage(de ? 'Verbindung fehlgeschlagen. Bitte versuche es noch einmal.' : 'Connection failed. Please try again.');
    } finally { setBusy(false); }
  }

  if (done) return <p role="status" data-testid="free-alert-done">{message}</p>;
  return <form className="beta-form" method="post" onSubmit={submit} data-testid="free-alert"
    aria-label={de ? 'Kostenloser Wohnungsalarm' : 'Free email alert'}>
    {limits && <>
      <label>{de ? 'Höchste Monatsmiete (€)' : 'Highest rent (€ a month)'}
        <input name="max_price" type="number" min="0" step="0.01" placeholder={de ? 'Beliebig' : 'Any'} /></label>
      <label>{de ? 'Höchster Finanzierungsbeitrag (€)' : 'Highest contribution (€)'}
        <input name="max_contribution" type="number" min="0" max={MAX_CONTRIBUTION_EUR} step="0.01"
          defaultValue={filters.max_contribution} placeholder={de ? 'Beliebig' : 'Any'} /></label>
    </>}
    <label>{de ? 'E-Mail' : 'Email'}<input name="email" type="email" autoComplete="email" required /></label>
    <button className="bg-[var(--p-ink)] rounded-lg text-[var(--p-bg)] py-3" disabled={busy}>
      {de ? (busy ? 'Wird gespeichert…' : 'Kostenlosen Alarm starten') : (busy ? 'Saving…' : 'Start free alert')}</button>
    {message && <div role="alert">{message}</div>}
    <p className="fine">{de ? 'Ein Suchauftrag pro E-Mail-Adresse. Abmelden geht in jeder E-Mail.'
      : 'One search per email address. Unsubscribe from any email.'}{' '}
      <a className="underline" href={de ? '/legal?lang=de#privacy' : '/legal#privacy'}>{de ? 'Datenschutz' : 'Privacy'}</a></p>
  </form>;
}
