'use client';

import { useState } from 'react';
import { useProfileMarker } from '@/components/AccountStatus';

export function KeyForm({ profile }: { profile?: { form: string; hasKey: boolean } }) {
  const marker = useProfileMarker();
  const [token, setToken] = useState('');
  const [hasKey, setHasKey] = useState(profile?.hasKey);
  const [owner, setOwner] = useState('');
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);

  async function submit(action: string, key?: string) {
    if (busy) return;
    if ((action === 'profile-replace' || action === 'rotate') &&
        !confirm('Replace your MCP key now? Your old key will stop working immediately.')) return;
    setBusy(true);
    setMessage('');
    try {
      const res = await fetch('/api/beta/account', {
        method: 'POST', headers: { 'Content-Type': 'application/json', ...(key && { Authorization: 'Bearer ' + key }),
          ...(profile && { 'X-Immo-Profile': profile.form }) },
        body: JSON.stringify({ action }),
      });
      const data = await res.json();
      if (!res.ok) setMessage(data.error);
      else if (data.url) window.location.assign(data.url);
      else { setToken(data.key); setHasKey(true); setOwner(data.managementKey || ''); }
    } catch { setMessage('Connection failed. Please try again.'); }
    setBusy(false);
  }

  return <>
    {token ? <div role="status"><h2>Save your MCP key</h2><code>{token}</code>
      {owner && <><h2>Save your management key separately</h2><p>Keep this out of your AI client. Use it for alerts, billing and key replacement.</p><code>{owner}</code><p><a className="beta-link" href="/alerts">Set up co-op alerts</a></p></>}
      <button className="beta-link" onClick={() => { setToken(''); setOwner(''); }}>I’ve saved my credentials. Hide them</button></div>
      : profile ? <button className="beta-button" disabled={busy || marker !== profile.form}
          onClick={() => submit(hasKey ? 'profile-replace' : 'profile-create')}>
          {hasKey ? 'Replace MCP key' : 'Create MCP key'}
        </button>
      : <button className="beta-button" disabled={busy} onClick={() => submit('claim')}>Show my keys</button>}
    {!profile && <>
      <h2>Manage an existing subscription</h2>
      <form className="beta-form" method="post" aria-label="Manage an existing subscription" onSubmit={e => {
        e.preventDefault();
        const action = ((e.nativeEvent as SubmitEvent).submitter as HTMLButtonElement)?.value || 'portal';
        // The unnamed input keeps keys out of native submissions before hydration.
        const key = e.currentTarget.querySelector('input')!.value.trim();
        e.currentTarget.reset();
        void submit(action, key);
      }}>
        <label>Management key<input type="password" autoComplete="off" required /></label>
        <button className="beta-button" value="portal" disabled={busy}>Manage billing</button>
        <button className="beta-link" value="rotate" disabled={busy}>Replace access key</button>
      </form>
    </>}
    <p role="status">{message}</p>
  </>;
}
