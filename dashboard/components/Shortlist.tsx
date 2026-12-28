'use client';

import { useSyncExternalStore } from 'react';

export const SHORTLIST_KEY = 'immo-buyer-list';
const changed = 'immo-buyer-list-changed';
type Choices = { saved: string[]; hidden: string[]; notes: Record<string, string> };
const blank: Choices = { saved: [], hidden: [], notes: {} };
let last: string | null = null;
let snapshot = blank;

function read() {
  try {
    const raw = localStorage.getItem(SHORTLIST_KEY);
    if (raw !== last) {
      const value = raw && JSON.parse(raw);
      snapshot = Array.isArray(value?.saved) && Array.isArray(value?.hidden) ? { ...blank, ...value } : blank;
      last = raw;
    }
  } catch { /* A storage-disabled browser can still keep the list in memory. */ }
  return snapshot;
}
function subscribe(update: () => void) {
  window.addEventListener(changed, update);
  window.addEventListener('storage', update);
  return () => { window.removeEventListener(changed, update); window.removeEventListener('storage', update); };
}
function save(patch: Partial<Choices>) {
  snapshot = { ...read(), ...patch };
  try { localStorage.setItem(SHORTLIST_KEY, JSON.stringify(snapshot)); }
  catch { /* Retain the in-memory copy until navigation. */ }
  window.dispatchEvent(new Event(changed));
}
export function useShortlist() {
  return useSyncExternalStore(subscribe, read, () => blank);
}

export function ChoiceButtons({ id, hide = true }: { id: string; hide?: boolean }) {
  const { saved, hidden, notes } = useShortlist();
  const active = saved.includes(id);
  const remove = () => {
    const remaining = { ...notes };
    delete remaining[id];
    return { saved: saved.filter(i => i !== id), notes: remaining };
  };
  return <div className="relative z-20 mt-3 flex flex-wrap gap-3 justify-between text-sm">
    <button className="rounded border px-3 py-2" aria-pressed={active} onClick={() => save(active ? remove() :
      { saved: [...saved, id], hidden: hidden.filter(i => i !== id) })}>
      <span aria-hidden="true">{active ? '♥' : '♡'}</span> {active ? 'Shortlisted' : 'Shortlist'}
    </button>
    {hide && <button className="underline" onClick={() => save({ ...remove(), hidden: [...hidden, id] })}>Not for me</button>}
  </div>;
}

export function ShortlistLink() {
  const { saved, hidden } = useShortlist();
  return <div className="my-2 flex gap-4 text-sm">
    <a className="underline" href="/dashboard/shortlist">Shortlist ({saved.length})</a>
    {hidden.length > 0 && <button className="underline" onClick={() => save({ hidden: [] })}>Show {hidden.length} hidden again</button>}
  </div>;
}

export function Note({ id }: { id: string }) {
  const { notes } = useShortlist();
  return <textarea className="mt-2 border rounded p-2 w-full" aria-label="Private note" placeholder="Private note" maxLength={1500}
    value={notes[id] ?? ''} onChange={event => save({ notes: { ...notes, [id]: event.target.value } })} />;
}
