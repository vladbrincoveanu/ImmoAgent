'use client';

import { useProfileMarker } from './AccountStatus';
import React, { useCallback, useEffect, useState } from 'react';
import { useSearch } from '@/lib/useFilters';

interface SavedSearch {
  _id: string;
  name: string;
  params: Record<string, string>;
  created_at: string;
  sale?: 'active' | 'pending';
}

export function SaveSearchButton() {
  const searchParams = useSearch();
  const marker = useProfileMarker();
  const [saved, setSaved] = useState(false);
  const [list, setList] = useState<SavedSearch[]>([]);
  const [open, setOpen] = useState(false);
  const [notice, setNotice] = useState('');
  const [sending, setSending] = useState<string>();

  const refresh = useCallback(async () => {
    if (!marker) return setList([]);
    try {
      const res = await fetch('/api/saved-searches', { headers: { 'X-Immo-Profile': marker } });
      if (res.status === 409) return location.reload();
      const data = await res.json();
      setList(data.items ?? []);
    } catch { setList([]); }
  }, [marker]);

  useEffect(() => { void refresh(); }, [refresh]);

  const handleSave = async () => {
    if (!marker) return;
    const paramsObj: Record<string, string> = {};
    searchParams.forEach((v, k) => { paramsObj[k] = v; });
    const name = prompt('Name this search:', `Search ${new Date().toLocaleDateString()}`);
    if (!name) return;
    const res = await fetch('/api/saved-searches', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Immo-Profile': marker },
      body: JSON.stringify({ name, params: paramsObj }),
    });
    if (res.status === 409) return location.reload();
    if (res.ok) {
      setSaved(true);
      setNotice('');
      setOpen(true);
      await refresh();
      setTimeout(() => setSaved(false), 2000);
    } else {
      alert("Could not save your search. Please try again.");
    }
  };

  const handleDelete = async (id: string) => {
    if (!marker || !confirm('Delete this saved search?')) return;
    await fetch(`/api/saved-searches?id=${id}`, { method: 'DELETE', headers: { 'X-Immo-Profile': marker } });
    await refresh();
  };

  const changeAlert = async (id: string, email?: string) => {
    if (!marker || sending) return;
    setSending(id);
    try {
      const res = await fetch('/api/sale-alert', { method: 'POST',
        headers: { 'X-Immo-Profile': marker, 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: email ? 'start' : 'stop', id, email }) });
      setNotice(res.ok ? (email ? 'Check your email to confirm within 24 hours.' : 'Alert stopped.') : (await res.json()).error);
      await refresh();
    } catch { setNotice('Could not update your alert. Try again later.'); }
    finally { setSending(undefined); }
  };

  const buildQuery = (params: Record<string, string>) => {
    const usp = new URLSearchParams(params);
    return usp.toString();
  };

  return (
    <div className="relative">
      <button
        type="button"
        disabled={!marker}
        onClick={handleSave}
        className="inline-flex items-center gap-1.5 rounded-md border border-border bg-white px-3 py-1.5 text-sm font-medium text-gray-700 hover:bg-gray-50 hover:border-muted transition-colors"
        data-testid="save-search-btn"
        title="Save current filters as a bookmark"
      >
        <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor">
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 5a2 2 0 012-2h10a2 2 0 012 2v16l-7-3.5L5 21V5z" />
        </svg>
        <span className="save-label">{saved ? 'Saved!' : 'Save search'}</span>
      </button>
      {list.length > 0 && (
        <button
          type="button"
          onClick={() => setOpen(!open)}
          className="ml-1 inline-flex items-center gap-1 rounded-md border border-border bg-white px-2 py-1.5 text-sm font-medium text-gray-700 hover:bg-gray-50"
          data-testid="saved-searches-toggle"
          aria-expanded={open}
          aria-label="Show saved searches"
        >
          <span className="text-xs">{list.length}</span>
          <svg className="w-3 h-3" fill="none" viewBox="0 0 24 24" stroke="currentColor">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" />
          </svg>
        </button>
      )}
      {open && list.length > 0 && (
        <div className="absolute right-0 top-full mt-1 w-80 max-w-[85vw] bg-white border border-border rounded-md shadow-lg z-50 max-h-96 overflow-y-auto">
          <div className="p-2 border-b border-border text-xs font-semibold text-muted uppercase tracking-wide">Saved searches</div>
          <p role="status" className="px-2 pt-2 text-xs">{notice || 'Free daily email for new homes for sale'}</p>
          {list.map((s) => (
            <div key={s._id} className="flex flex-wrap items-center justify-between p-2 hover:bg-gray-50 border-b border-gray-100">
              <a
                href={`/dashboard?${buildQuery(s.params)}`}
                className="flex-1 min-w-0"
              >
                <p className="text-sm font-medium text-text truncate">{s.name}</p>
                <p className="text-[10px] text-muted">{new Date(s.created_at).toLocaleString()}</p>
              </a>
              <button
                onClick={() => handleDelete(s._id)}
                className="ml-2 p-1 text-muted hover:text-red-600"
                aria-label="Delete"
              >
                <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
                </svg>
              </button>
              {s.params.genossenschaft !== 'true' && (s.sale ? (
                <div className="mt-2 flex w-full items-center justify-between gap-2 text-xs">
                  <span>{s.sale === 'active' ? 'Daily email on' : 'Awaiting confirmation'}</span>
                  <button type="button" className="underline" disabled={!!sending}
                    onClick={() => changeAlert(s._id)}>{s.sale === 'active' ? 'Stop alert' : 'Cancel alert'}</button>
                </div>
              ) : (
                <form aria-label={'Sale alert for ' + s.name} className="mt-2 flex w-full gap-2 text-sm"
                  onSubmit={event => {
                    event.preventDefault();
                    const email = new FormData(event.currentTarget).get('email');
                    if (typeof email === 'string' && email.trim()) void changeAlert(s._id, email.trim());
                  }}>
                  <input type="email" name="email" required autoComplete="email" maxLength={254}
                    aria-label={'Email for ' + s.name} placeholder="Email address"
                    className="min-w-0 flex-1 rounded border border-border px-2 py-2" />
                  <button type="submit" className="shrink-0 underline" disabled={!!sending}>
                    {sending === s._id ? 'Sending…' : 'Get daily email'}
                  </button>
                </form>
              ))}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
