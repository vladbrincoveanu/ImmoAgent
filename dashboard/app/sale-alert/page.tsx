'use client';

import { useState } from 'react';

export default function SaleAlert() {
  const [message, show] = useState('');
  const [busy, setBusy] = useState(false);
  return <main className="wrap py-12">
    <h1 className="text-2xl">Email alerts</h1>
    <p className="my-4" role="status">{message || 'Use the button below to confirm the action in your email.'}</p>
    {['confirm', 'unsubscribe'].map(action => <button key={action} type="button" disabled={busy}
      className="mr-3 rounded border px-4 py-2" onClick={async () => {
        const [requested, token] = location.hash.slice(1).split('/');
        if (requested !== action) return show('Choose the action that matches your email link.');
        setBusy(true);
        try {
          const res = await fetch('/api/sale-alert', { method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ action, token }) });
          if (!res.ok) throw new Error((await res.json()).error);
          show(action === 'confirm' ? 'Your alert is active. Only new matches will be emailed.' : 'You’re unsubscribed. We won’t send this email again.');
          history.replaceState(null, '', location.pathname);
        } catch (e) { show(e instanceof Error ? e.message : 'Try again later.'); setBusy(false); }
      }}>{action === 'confirm' ? 'Confirm alert' : 'Unsubscribe'}</button>)}
  </main>;
}
