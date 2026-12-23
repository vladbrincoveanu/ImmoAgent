'use client';

import { useEffect, useState } from 'react';
import { useProfileMarker } from './AccountStatus';
import { districts } from '@/lib/district-names';
import names from '@/data/graetzl.json';
import type { RankingPreferences } from '@/lib/purchase-ranking';

const endpoint = '/api/account/ranking';
type Change = { areas: RankingPreferences } | { listing: string; address: string };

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
      if (!response.ok) return data.error || 'Could not save your preferences.';
      set(prev => {
        if (data.areas) return { ...data.areas, addresses: prev?.addresses };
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

function options() {
  return [[15, 'First choice'], [12, 'Priority'], [8, 'Open'], [4, 'Selective'], [0, 'Last choice']].map(
    ([points, label]) => <option value={points} key={points}>{label} · {points}</option>);
}

// Innere Stadt is one Grätzl, so an exception for it is the district's own choice.
function mergeInnereStadt({ districts, graetzl, ...rest }: RankingPreferences): RankingPreferences {
  const { 101: exception, ...others } = graetzl ?? {};
  return { ...rest, districts: exception === undefined ? districts : { ...districts, 1010: exception }, graetzl: others };
}

export function RankingSettings({ settings }: { settings: Settings }) {
  const { preferences, marker, save } = settings;
  const [district, setDistrict] = useState(1);
  const [draft, setDraft] = useState<RankingPreferences>({});
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => { setDraft(mergeInnereStadt(preferences ?? {})); }, [preferences]);
  const zip = 1000 + district * 10;
  const base = draft.districts?.[zip] ?? 8;
  return <details className="mb-5 text-sm">
    <summary className="cursor-pointer font-medium">Location preferences
      <span className="block mt-1 font-normal text-[var(--p-muted)] sm:ml-2 sm:inline">45 location · 30 value · 12.5 neutral</span></summary>
    <div className="mt-3 space-y-3 rounded-xl border border-[var(--rule)] p-4">
      <p>Choose a district, then set any neighbourhood exceptions. A last choice stays eligible. Walks start at verified entrances.</p>
      <div className="flex flex-wrap gap-2">
        <select className={select} aria-label="District to rank" value={district} onChange={e => setDistrict(Number(e.target.value))}>
          {districts.map((name, i) => <option key={i} value={i + 1}>{i + 1} · {name}</option>)}
        </select>
        <select className={select} aria-label="District preference" value={base} onChange={e =>
          setDraft({ ...draft, districts: { ...draft.districts, [zip]: Number(e.target.value) } })}>{options()}</select>
      </div>
      {district !== 1 && <div className="grid gap-x-6 gap-y-2 lg:grid-cols-2">
        {Object.entries(names).filter(([id]) => Math.floor(Number(id) / 100) === district).map(([id, name]) =>
          <label key={id} className="flex items-center justify-between gap-2">{name}
            <select className={select} value={draft.graetzl?.[id] ?? ''} onChange={e => {
              const graetzl = { ...draft.graetzl };
              if (e.target.value) graetzl[id] = Number(e.target.value);
              else delete graetzl[id];
              setDraft({ ...draft, graetzl });
            }}><option value="">District · {base}</option>{options()}</select>
          </label>)}
      </div>}
      <div className="flex flex-wrap items-center gap-4">
        <button type="button" className={button} disabled={busy || !marker} onClick={async () => {
          setBusy(true);
          const error = await save({ areas: { districts: draft.districts ?? {}, graetzl: draft.graetzl ?? {} } });
          setMessage(error || 'Preferences applied.');
          setBusy(false);
        }}>Apply preferences</button>
        <label className="cursor-pointer underline underline-offset-4">Import preferences
          <input type="file" accept=".json" className="sr-only" onChange={async e => {
            const file = e.target.files?.[0];
            if (!file) return;
            try {
              const parsed = JSON.parse(await file.text());
              if (!parsed.districts && !parsed.graetzl) throw new Error();
              setDraft(mergeInnereStadt({ districts: parsed.districts, graetzl: parsed.graetzl }));
              setMessage('Imported. Apply preferences to update your results.');
            } catch { setMessage('Choose a JSON file with districts or Grätzl.'); }
          }} />
        </label>
        <button type="button" className="underline underline-offset-4" onClick={() => setDraft({})}>Reset areas</button>
      </div>
      <p className="text-[var(--p-muted)]">{marker === 'guest' ? 'Applies to this view only. Sign in to save changes.' : 'Saved privately to your account.'}</p>
      <p role="status">{message}</p>
    </div>
  </details>;
}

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
