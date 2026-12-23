'use client';

import { useEffect, useState } from 'react';
import { useProfileMarker } from './AccountStatus';
import type { RankingPreferences } from '@/lib/purchase-ranking';

const endpoint = '/api/account/ranking';
type Change = { listing: string; address: string };

export function useRankingSettings() {
  const marker = useProfileMarker();
  const [preferences, set] = useState<RankingPreferences>();
  const [failure, setFailure] = useState('');
  useEffect(() => {
    if (!marker || marker === 'guest') return;
    const controller = new AbortController();
    fetch(endpoint, { headers: { 'X-Immo-Profile': marker }, signal: controller.signal, cache: 'no-store' })
      .then(async res => {
        if (!res.ok) throw new Error();
        const data = await res.json();
        if (!controller.signal.aborted && Object.keys(data).length) set(data);
      }).catch(() => { if (!controller.signal.aborted) setFailure('Could not load personal rankings. Showing general scores.'); });
    return () => controller.abort();
  }, [marker]);

  async function save(change: Change) {
    if (!marker) return 'Waiting for account information.';
    try {
      const response = await fetch(endpoint, { method: 'POST', headers: {
        'X-Immo-Profile': marker, 'Content-Type': 'application/json',
      }, body: JSON.stringify(change) });
      const data = await response.json();
      if (!response.ok) return data.error || 'Could not save the address.';
      set(prev => {
        const addresses = { ...prev?.addresses };
        if (data.address) addresses[data.listing] = data.address;
        else delete addresses[data.listing];
        return { ...prev, addresses };
      });
      setFailure('');
      return '';
    } catch { return 'Could not save. Please try again.'; }
  }
  return { preferences, save, marker, failure };
}
export type RankingSettingsState = ReturnType<typeof useRankingSettings>;
type Settings = RankingSettingsState;

const select = 'rounded-md border border-[var(--rule)] bg-[var(--p-bg)] px-2 py-2 min-w-0 text-sm';
const button = 'rounded-lg bg-[var(--p-ink)] px-4 py-2 text-sm font-medium text-[var(--p-bg)] disabled:opacity-50';

export function PrivateAddress({ settings, id }: { settings: Settings; id: string }) {
  const saved = settings.preferences?.addresses?.[id];
  const [status, setStatus] = useState('');
  const [address, setAddress] = useState(saved ?? '');
  const [busy, setBusy] = useState(false);
  useEffect(() => setAddress(saved ?? ''), [saved]);
  return <form className="mb-4 space-y-2 text-sm" onSubmit={async e => {
    e.preventDefault();
    setBusy(true);
    const error = await settings.save({ listing: id, address: address.trim() });
    setStatus(error || (address.trim() ? 'Entrance verified. Updating your score.' : 'Correction removed.'));
    setBusy(false);
  }}>
    <label className="block font-medium" htmlFor="private-entrance">Private address correction</label>
    <p>Use a street and house number in this district. {settings.marker === 'guest'
      ? 'Only this view changes. Sign in to save the home.' : 'Only your ranking changes. Clear the address to remove it.'}</p>
    <div className="flex flex-wrap gap-2">
      <input id="private-entrance" className={select + ' grow'} maxLength={180} value={address} autoComplete="off"
        placeholder="Street and house number" onChange={e => setAddress(e.target.value)} />
      <button className={button} disabled={!settings.marker || busy || (!address.trim() && !saved)}>
        {!address.trim() && saved ? 'Remove correction' : settings.marker === 'guest' ? 'Verify address' : 'Save home and address'}</button>
    </div>
    <p role="status">{status}</p>
  </form>;
}
