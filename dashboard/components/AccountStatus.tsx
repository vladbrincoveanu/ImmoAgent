'use client';

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { markOwnDevice } from '@/lib/own-device';
import { historyLimit } from '@/lib/site';

type Status = { marker: string; initial: string | null; history: boolean; marks: boolean; available: boolean; profilePro: boolean; pro: boolean; admin: boolean };
type Mark = 'viewed' | 'shared';
const Context = createContext<Status | null>(null);
const Marks = createContext<{ marks: Record<string, Mark>; add: (id: string, mark: Mark) => void }>({ marks: {}, add: () => {} });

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
      try {
        const res = await fetch('/api/account', { cache: 'no-store', signal: controller.signal });
        if (!res.ok) throw new Error();
        const next: Status = await res.json();
        if (controller.signal.aborted) return;
        // Discard the whole previous page, including any server-rendered account data.
        if (marker && marker !== next.marker) return location.reload();
        marker = next.marker;
        setStatus(next);
        // Keep the owner's browser out of the visit totals, including after signing out.
        if (next.admin) markOwnDevice();
        if (next.marks) void loadMarks(next.marker, controller.signal);
        else setMarks({});
      } catch {
        if (!controller.signal.aborted) setStatus(null);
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
  return <Context.Provider value={status}><Marks.Provider value={value}>{children}</Marks.Provider></Context.Provider>;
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
