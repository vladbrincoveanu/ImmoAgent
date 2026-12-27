'use client';

import { useState } from 'react';
import { proName } from '@/lib/site';

export function WithdrawForm() {
  const [values, set] = useState({ name: '', contract: '', email: '' });
  const [review, proceed] = useState(false);
  const [receipt, done] = useState('');
  const [busy, sending] = useState(false);
  const [warning, show] = useState('');
  if (receipt) return <p role="status" className="rounded border p-4">Widerruf eingegangen am {receipt}. Die Bestätigung wird per E-Mail versandt.</p>;
  return <form className="grid gap-4 rounded-lg border p-5" onSubmit={async event => {
    event.preventDefault();
    if (!review) return proceed(true);
    if (busy) return;
    sending(true);
    try {
      const res = await fetch('/api/withdraw', { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...values, confirm: true }) });
      if (!res.ok) throw new Error();
      done((await res.json()).received);
    } catch { show('Übermittlung fehlgeschlagen. Prüfe deine Angaben, versuche es erneut oder nutze die E-Mail-Adresse unten.'); }
    finally { sending(false); }
  }}>
    {review ? <>
      <p>Hiermit widerrufe ich meinen Vertrag über {proName}.</p>
      <p className="break-all">{values.name}<br/>{values.contract}<br/>{values.email}</p>
      <button type="button" className="underline" disabled={busy} onClick={() => proceed(false)}>Angaben ändern</button>
    </> : (['name', 'contract', 'email'] as const).map(field => <label key={field}>
      {{ name: 'Vor- und Nachname', contract: 'Vertrag (z. B. Abo-Nummer oder E-Mail beim Kauf)', email: 'E-Mail für die Bestätigung' }[field]}
      <input className="block border p-2 w-full rounded" type={field === 'email' ? 'email' : 'text'} required
        maxLength={field === 'name' ? 140 : 254} value={values[field]} onChange={e => set({ ...values, [field]: e.target.value })} />
    </label>)}
    {warning && <p role="alert">{warning}</p>}
    <button type="submit" className="bg-slate-900 rounded p-3 text-white" disabled={busy}>{review ? 'Widerruf bestätigen' : 'Weiter zur Prüfung'}</button>
  </form>;
}
