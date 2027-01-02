'use client';

import { useCallback, useMemo, useState, useSyncExternalStore } from 'react';
import { applyEdit, favouriteLimit, isEmpty, noTrack, type Edit, type FavouriteState, type SavedHome, type Track } from '@/lib/favourites';
import { removePhotos } from '@/lib/home-photos';
import { useAccountFavourites } from './AccountStatus';

// The names come from the shortlist that this list grew out of. Keep them, so nobody loses a saved home.
const storage = 'immo-buyer-list';
const changed = 'immo-buyer-list-changed';
type Choices = {
  saved: string[]; hidden: string[]; notes: Record<string, string>;
  since: Record<string, number>; tracks: Record<string, Track>; photos: Record<string, number>;
};
const blank: Choices = { saved: [], hidden: [], notes: {}, since: {}, tracks: {}, photos: {} };
let last: string | null = null;
let snapshot = blank;

function read() {
  try {
    const raw = localStorage.getItem(storage);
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
  try { localStorage.setItem(storage, JSON.stringify(snapshot)); }
  catch { /* Retain the in-memory copy until navigation. */ }
  window.dispatchEvent(new Event(changed));
}
const without = <T,>(record: Record<string, T>, ids: string[]) =>
  Object.fromEntries(Object.entries(record).filter(([id]) => !ids.includes(id)));

/** This device forgets a home. Its note and photos only ever live here, so they go unless the account takes the home over. */
function forget(ids: string[], moved = false) {
  const { saved, since, tracks, notes, photos } = read();
  save({ saved: saved.filter(id => !ids.includes(id)), since: without(since, ids), tracks: without(tracks, ids),
    ...(!moved && { notes: without(notes, ids), photos: without(photos, ids) }) });
  // The count can lag behind a picture that is still being added, so always look.
  if (!moved) for (const id of ids) void removePhotos(id).catch(() => {});
}

export type Favourite = SavedHome & { device?: boolean };
type Result = 'ok' | 'full' | 'gone' | 'failed';
type Change = { add: { id: string; since?: number; track?: Track }[] } | { remove: string } | { id: string; muted: boolean }
  | ({ id: string } & Edit) | { emails: boolean };
// Every card has its own hook, so line up the changes of the whole page. Each answer then contains the change before it.
let line: Promise<unknown> = Promise.resolve();

export function useFavourites() {
  const device = useSyncExternalStore(subscribe, read, () => blank);
  const { ready, failed, marker, state, setState, canSignIn } = useAccountFavourites();
  // Newest first. Homes from before we kept the date stay in the order they were saved.
  const homes = useMemo<Favourite[]>(() => [
    ...state?.homes ?? [],
    ...device.saved.filter(id => !state?.homes.some(home => home.id === id)).map(id => ({
      id, since: device.since[id], device: true, tracked: !isEmpty(device.tracks[id]) })),
  ].sort((a, b) => (b.since ?? 0) - (a.since ?? 0)), [state, device]);

  const send = useCallback((change: Change) => {
    const turn = line.then(async () => {
      const res = await fetch('/api/account/favourites', {
        method: 'POST', signal: AbortSignal.timeout(15000), headers: { 'Content-Type': 'application/json', 'X-Immo-Profile': marker! }, body: JSON.stringify(change),
      }).catch(() => null);
      if (res?.status === 409) location.reload();
      const next: FavouriteState | null = res?.ok ? await res.json().catch(() => null) : null;
      if (next) setState(next);
      const result: Result = next ? 'ok' : res?.status === 403 ? 'full' : res?.status === 404 ? 'gone' : 'failed';
      return { result, next };
    });
    line = turn.catch(() => {});
    return turn;
  }, [marker, setState]);
  const post = useCallback(async (change: Change) => (await send(change)).result, [send]);

  return {
    ...device, homes, post, ready, failed, canSignIn, signedIn: !!marker, marker,
    /** Homes that the account does not hold, or not with everything recorded here. */
    onlyHere: device.saved.filter(id => !isEmpty(device.tracks[id]) || !state?.homes.some(home => home.id === id)).length,
    emails: state?.emails ?? false, mail: state?.mail ?? false,
    async add(id: string): Promise<Result> {
      const result = marker ? await post({ add: [{ id }] }) : 'ok';
      if (result !== 'ok') return result;
      const { saved, hidden, since } = read();
      save({ hidden: hidden.filter(other => other !== id), ...(!marker && { saved: [...saved.filter(other => other !== id), id], since: { ...since, [id]: Date.now() } }) });
      return 'ok';
    },
    async remove(id: string): Promise<Result> {
      const result = state?.homes.some(home => home.id === id) ? await post({ remove: id }) : 'ok';
      if (result === 'ok') forget([id]);
      return result;
    },
    /** Move the homes on this device to the account. One that the account did not take stays here. */
    async move(): Promise<Result> {
      const { saved, since, tracks } = read();
      const { result, next } = await send({ add: saved.slice(0, favouriteLimit).map(id => ({ id, since: since[id], track: tracks[id] })) });
      if (next) forget(saved.filter(id => next.homes.some(home => home.id === id)), true);
      return result;
    },
    hide(id: string) { save({ hidden: [...read().hidden.filter(other => other !== id), id] }); },
    showHidden() { save({ hidden: [] }); },
    note(id: string, text: string) { save({ notes: { ...read().notes, [id]: text } }); },
    editHere(id: string, edit: Edit) {
      const { tracks } = read(), track = applyEdit(tracks[id] ?? noTrack, edit);
      save({ tracks: isEmpty(track) ? without(tracks, [id]) : { ...tracks, [id]: track } });
    },
    countPhotos(id: string, count: number) { if ((read().photos[id] ?? 0) !== count) save({ photos: count ? { ...read().photos, [id]: count } : without(read().photos, [id]) }); },
  };
}

export function Heart({ full }: { full?: boolean }) {
  return <svg width="18" height="18" viewBox="0 0 24 24" fill={full ? 'currentColor' : 'none'} stroke="currentColor"
    strokeWidth="1.8" strokeLinejoin="round" aria-hidden="true">
    <path d="M12 20.5C5.5 16 3 12.6 3 8.9A4.9 4.9 0 0 1 12 6.2a4.9 4.9 0 0 1 9 2.7c0 3.7-2.5 7.1-9 11.6Z" />
  </svg>;
}

const problems: Record<Exclude<Result, 'ok'>, string> = {
  full: `An account keeps up to ${favouriteLimit} favourites. Remove one first.`,
  gone: 'This ad is no longer available.',
  failed: 'Couldn’t save that. Try again.',
};

export function FavouriteButtons({ id, hide = true }: { id: string; hide?: boolean }) {
  const list = useFavourites();
  const [state, setState] = useState<'saving' | 'remove' | 'hide' | Exclude<Result, 'ok'>>();
  const home = list.homes.find(other => other.id === id);
  // A note, a recorded step or a photo took work, so a stray tap must not delete it.
  const records = !!home && (home.tracked || !!list.notes[id]?.trim() || !!list.photos[id]);
  async function run(action: 'add' | 'remove' | 'hide') {
    setState('saving');
    const result = action === 'add' ? await list.add(id) : home ? await list.remove(id) : 'ok';
    if (result !== 'ok') return setState(result);
    setState(undefined);
    if (action === 'hide') list.hide(id);
  }
  if (state === 'remove' || state === 'hide') {
    return <div className="favourite-buttons" role="group" aria-label="Remove favourite">
      <p>This also deletes what you recorded, your note and your photos for this home.</p>
      <button type="button" autoFocus onClick={() => setState(undefined)}>Keep</button>
      <button type="button" className="danger" onClick={() => run(state)}>Remove</button>
    </div>;
  }
  return <div className="favourite-buttons">
    <button type="button" aria-pressed={!!home} disabled={!list.ready || state === 'saving'} data-busy={state === 'saving' || undefined}
      onClick={() => home && records ? setState('remove') : run(home ? 'remove' : 'add')}>
      <Heart full={!!home} /> {home ? 'Favourite' : 'Add to favourites'}
    </button>
    {hide && <button type="button" className="quiet" disabled={!list.ready || state === 'saving'}
      onClick={() => records ? setState('hide') : run('hide')}>Not for me</button>}
    {state && state !== 'saving' && <p role="alert">{problems[state]}</p>}
  </div>;
}

export function FavouritesLink() {
  const { homes, hidden, showHidden } = useFavourites();
  return <div className="my-2 flex gap-4 text-sm">
    <a className="underline" href="/dashboard/favourites">Favourites ({homes.length})</a>
    {hidden.length > 0 && <button className="underline" onClick={showHidden}>Show {hidden.length} hidden again</button>}
  </div>;
}
