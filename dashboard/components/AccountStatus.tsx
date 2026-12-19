'use client';

import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';

type Status = { marker: string; initial: string | null; history: boolean; available: boolean; profilePro: boolean; admin: boolean };
const Context = createContext<Status | null>(null);

export function useProfileMarker() {
  return useContext(Context)?.marker;
}

export function useProfilePro() {
  return useContext(Context)?.profilePro === true;
}

export function useProfileAdmin() {
  return useContext(Context)?.admin === true;
}

export function AccountStatus({ children }: { children: ReactNode }) {
  const [status, setStatus] = useState<Status | null>(null);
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
      } catch {
        if (!controller.signal.aborted) setStatus(null);
      }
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
  return <Context.Provider value={status}>{children}</Context.Provider>;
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
  const [changed, setChanged] = useState(false);
  useEffect(() => {
    setChanged(false);
    if (!marker) return;
    let current = true;
    void fetch('/api/account/history', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Immo-Profile': marker },
      body: JSON.stringify({ id }), referrerPolicy: 'no-referrer' }).then(res => {
      // Reloading or retrying here could record this visit under a different account.
      if (current && res.status === 409) setChanged(true);
    }).catch(() => {});
    return () => { current = false; };
  }, [marker, id]);
  return changed ? <p role="status" className="bg-amber-50 px-4 py-2 text-sm text-amber-950">
    Your session changed. This listing wasn’t added to your history.
  </p> : null;
}
