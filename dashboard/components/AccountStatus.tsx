'use client';

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { markOwnDevice } from '@/lib/own-device';
import type { FavouriteState } from '@/lib/favourites';
import { freeWatches, historyLimit, proWatches } from '@/lib/site';

type Status = { marker: string; initial: string | null; history: boolean; marks: boolean; watching: string[]; favourites: FavouriteState; available: boolean; profilePro: boolean; pro: boolean; admin: boolean };
type Mark = 'viewed' | 'shared';
const Context = createContext<Status | null>(null);
const Marks = createContext<{ marks: Record<string, Mark>; add: (id: string, mark: Mark) => void }>({ marks: {}, add: () => {} });
const Watching = createContext<{ watching: string[]; setWatching: (update: (ids: string[]) => string[]) => void }>({ watching: [], setWatching: () => {} });
type Saved = { ready: boolean; failed?: boolean; marker?: string; canSignIn?: boolean; state: FavouriteState | null };
const Favourites = createContext<Saved & { setState: (state: FavouriteState) => void }>({ ready: false, state: null, setState: () => {} });

/** The favourites of a signed-in account. Without one, `marker` is missing and the device keeps its own list.
 * Until `ready`, nobody knows which of the two applies. */
export const useAccountFavourites = () => useContext(Favourites);

export function useProfileMarker() {
  return useContext(Context)?.marker;
}

export function useProfilePro() {
  return useContext(Context)?.profilePro === true;
}

/** Pro through the profile or this device's management key. */
export function usePro() {
  return useContext(Context)?.pro === true;
}

export function useProfileAdmin() {
  return useContext(Context)?.admin === true;
}

export function AccountStatus({ children }: { children: ReactNode }) {
  const [status, setStatus] = useState<Status | null>(null);
  const [marks, setMarks] = useState<Record<string, Mark>>({});
  const [watching, setWatching] = useState<string[]>([]);
  const [favourites, setFavourites] = useState<Saved>({ ready: false, state: null });
  const edits = useRef(0);
  const added = useRef(0);
  const add = useCallback((id: string, mark: Mark) => {
    added.current++;
    setMarks(old => old[id] === 'shared' ? old : { ...old, [id]: mark });
  }, []);
  useEffect(() => {
    let marker: string | undefined;
    let pending: AbortController | undefined;
    async function refresh() {
      pending?.abort();
      const controller = pending = new AbortController();
      const before = edits.current;
      try {
        const res = await fetch('/api/account', { cache: 'no-store', signal: controller.signal });
        if (!res.ok) throw new Error();
        const next: Status = await res.json();
        if (controller.signal.aborted) return;
        // Discard the whole previous page, including any server-rendered account data.
        if (marker && marker !== next.marker) return location.reload();
        marker = next.marker;
        setStatus(next);
        setWatching(next.watching);
        // An answer from before the latest heart would undo it on screen.
        setFavourites(old => ({ ready: true, marker: next.initial ? next.marker : undefined, canSignIn: !next.initial && next.available,
          state: !next.initial ? null : edits.current === before ? next.favourites : old.state }));
        // Keep the owner's browser out of the visit totals, including after signing out.
        if (next.admin) markOwnDevice();
        if (next.marks) void loadMarks(next.marker, controller.signal);
        else setMarks({});
      } catch {
        if (controller.signal.aborted) return;
        setStatus(null);
        // A phone that wakes up offline keeps the list it had.
        setFavourites(old => old.ready ? old : { ...old, ready: true, failed: true });
      }
    }
    async function loadMarks(marker: string, signal: AbortSignal) {
      const before = added.current;
      try {
        const res = await fetch('/api/account/marks', { cache: 'no-store', signal, headers: { 'X-Immo-Profile': marker } });
        if (!res.ok) return;
        const saved = await res.json();
        // Keep marks added while this request was on its way.
        if (!signal.aborted) setMarks(old => added.current === before ? saved
          : { ...saved, ...Object.fromEntries(Object.entries(old).filter(([id, mark]) => mark === 'shared' || !saved[id])) });
      } catch { /* Marks are optional. Keep the ones already shown. */ }
    }
    const visible = () => { if (!document.hidden) void refresh(); };
    const restored = (event: PageTransitionEvent) => { if (event.persisted) location.reload(); };
    void refresh();
    document.addEventListener('visibilitychange', visible);
    window.addEventListener('pageshow', restored);
    return () => {
      pending?.abort();
      document.removeEventListener('visibilitychange', visible);
      window.removeEventListener('pageshow', restored);
    };
  }, []);
  const value = useMemo(() => ({ marks, add }), [marks, add]);
  const watch = useMemo(() => ({ watching, setWatching }), [watching]);
  const saved = useMemo(() => ({ ...favourites, setState: (state: FavouriteState) => {
    edits.current++;
    setFavourites(old => ({ ...old, state }));
  } }), [favourites]);
  return <Context.Provider value={status}><Marks.Provider value={value}><Watching.Provider value={watch}><Favourites.Provider value={saved}>
    {children}
  </Favourites.Provider></Watching.Provider></Marks.Provider></Context.Provider>;
}

const postVisit = (marker: string, id: string, shared = false) => fetch('/api/account/history', {
  method: 'POST', keepalive: true, headers: { 'Content-Type': 'application/json', 'X-Immo-Profile': marker },
  body: JSON.stringify({ id, shared }), referrerPolicy: 'no-referrer',
});

export function useRecordListing() {
  const status = useContext(Context);
  const { add } = useContext(Marks);
  return (id: string, mark: Mark) => {
    // Consent from before marks covers only the listing pages someone opens here.
    if (!status?.marks) return;
    void postVisit(status.marker, id, mark === 'shared').then(res => { if (res.ok) add(id, mark); }).catch(() => {});
  };
}

export function useListingMark(id: string, de = false) {
  const mark = useContext(Marks).marks[id];
  return mark && { viewed: de ? 'Angesehen' : 'Viewed', shared: de ? 'Geteilt' : 'Shared' }[mark];
}

export function ListingMark({ id, de }: { id: string; de?: boolean }) {
  const label = useListingMark(id, de);
  return label ? <span className="listing-mark" data-testid="listing-mark">{label}</span> : null;
}

export function MarkOffer() {
  const status = useContext(Context);
  const [state, setState] = useState<'saving' | 'failed'>();
  if (!status?.initial || status.marks) return null;
  async function enable() {
    setState('saving');
    const body = new FormData();
    body.set('form', status!.marker);
    body.set('action', 'enable');
    const res = await fetch('/api/account', { method: 'POST', body }).catch(() => null);
    if (res?.ok && !new URL(res.url).search) location.reload();
    else setState('failed');
  }
  return <p className="mark-offer">
    Mark the homes you’ve viewed or shared? We’ll keep your last {historyLimit} in your account. <a href="/legal#privacy">Privacy</a>
    <button type="button" disabled={state === 'saving'} onClick={enable}>Turn on marks</button>
    {state === 'failed' && <span role="alert">Couldn’t turn on marks. Try again.</span>}
  </p>;
}

export function useWatching(id: string) {
  return useContext(Watching).watching.includes(id);
}

export function WatchListing({ id, rental }: { id: string; rental: boolean }) {
  const status = useContext(Context);
  const { watching, setWatching } = useContext(Watching);
  const [state, setState] = useState<'saving' | 'signin' | 'full' | 'gone' | 'failed'>();
  if (!status || (!status.initial && !status.available)) return null;
  const on = watching.includes(id);
  async function toggle() {
    if (!status!.initial) return setState('signin');
    setState('saving');
    const res = await fetch('/api/account/watch', {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Immo-Profile': status!.marker },
      body: JSON.stringify({ id, watch: !on }),
    }).catch(() => null);
    if (res?.status === 409) return location.reload();
    if (res?.ok) setWatching(ids => on ? ids.filter(other => other !== id) : [...ids, id]);
    setState(res?.ok ? undefined : res?.status === 403 ? 'full' : res?.status === 404 ? 'gone' : 'failed');
  }
  const news = rental ? 'if the ad is taken down' : 'if the price drops or the ad is taken down';
  return <div className="watch-listing">
    <button type="button" aria-pressed={on} disabled={state === 'saving'} onClick={toggle}>
      <svg width="18" height="18" viewBox="0 0 24 24" fill={on ? 'currentColor' : 'none'} stroke="currentColor"
        strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M5 10a7 7 0 0 1 14 0c0 5 2 5 2 7H3c0-2 2-2 2-7ZM10 21h4" />
      </svg>
      {on ? 'Watching' : 'Watch this flat'}
    </button>
    <p role="status">{
      // A new tab keeps this listing open. It reloads signed in when the visitor comes back.
      state === 'signin' ? <><a href="/account" target="_blank">Sign in with Google</a> and we’ll email you {news}.</>
        : state === 'full' ? (status.pro ? <>You’re watching {proWatches} homes, the most Pro allows. <a href="/account#watching">Choose which to keep</a></>
          : <>You can watch {freeWatches === 1 ? 'one home' : freeWatches + ' homes'} for free. <a href="/account#watching">Change it</a> or <a href="/mcp">watch up to {proWatches} with Pro</a>.</>)
          : state === 'gone' ? 'This ad is no longer available.'
            : state === 'failed' ? 'Couldn’t save that. Try again.'
              : on ? <>We’ll email you {news}. <a href="/account#watching">Watched homes</a></> : <>Get an email {news}.</>
    }</p>
  </div>;
}

export function AccountLink({ de, close }: { de: boolean; close: () => void }) {
  const status = useContext(Context);
  const label = status?.initial ? (de ? 'Mein Profil' : 'My profile')
    : status?.available ? (de ? 'Anmelden' : 'Sign in') : (de ? 'Konto' : 'Account');
  return <a href="/account" className="account-link" onClick={close} aria-label={label} title={label}>
    {status?.initial ? <strong aria-hidden="true">{status.initial}</strong> :
      <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor"
        strokeWidth="1.7" strokeLinecap="round" aria-hidden="true">
        <circle cx="12" cy="8" r="4" /><path d="M4 21a8 8 0 0 1 16 0" />
      </svg>}
    <span>{label}</span>
  </a>;
}

export function ListingVisit({ id }: { id: string }) {
  const status = useContext(Context);
  const marker = status?.history && status.marker;
  const marked = status?.marks;
  const { add } = useContext(Marks);
  const [changed, setChanged] = useState(false);
  useEffect(() => {
    setChanged(false);
    if (!marker) return;
    let current = true;
    void postVisit(marker, id).then(res => {
      if (res.ok && marked) add(id, 'viewed');
      // Reloading or retrying here could record this visit under a different account.
      if (current && res.status === 409) setChanged(true);
    }).catch(() => {});
    return () => { current = false; };
  }, [marker, marked, id, add]);
  return changed ? <p role="status" className="bg-amber-50 px-4 py-2 text-sm text-amber-950">
    Your session changed. This listing wasn’t added to your history.
  </p> : null;
}
