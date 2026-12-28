'use client';

import { useEffect, useState } from 'react';
import { eur } from '@/lib/financing';
import type { PurchaseFacts } from '@/lib/types';
import styles from './buyer.module.css';

const key = 'immo-wien.buyer-watch';
type Flat = { id: string; label: string; terms: string };
function watchTerms(ad: PurchaseFacts) {
  return [ad.package_eur ? eur(ad.package_eur) : 'Price unclear',
    ad.possession === 'open_ended_tenancy' ? 'Open-ended tenancy' : ad.possession === 'fixed_term_tenancy' ? 'Fixed-term tenancy'
      : ad.possession === 'tenancy' ? 'Tenancy disclosed' : ad.possession === 'advertised_available' ? 'Advertised available' : 'Handover unclear',
    ad.advertised_lease_end && 'Advertised lease end ' + ad.advertised_lease_end,
    ad.advertised_handover && 'Advertised handover ' + ad.advertised_handover,
    ad.leasehold_disclosed && 'Leased land'].filter(Boolean).join(' · ');
}

export function Watchlist({ current }: { current: (PurchaseFacts & { id: string; label: string }) | null }) {
  const [watching, setWatching] = useState<Flat[]>([]);
  const [latest, setLatest] = useState<Record<string, string>>({});
  const [temporary, setTemporary] = useState(false);
  useEffect(() => {
    try {
      const rows = JSON.parse(sessionStorage.getItem(key) ?? '[]');
      setWatching(rows.filter((r: Flat) => /^[a-f0-9]{24}$/.test(r.id) &&
        typeof r.terms === 'string' && typeof r.label === 'string').slice(0, 5));
    } catch { setTemporary(true); }
  }, []);
  function save(rows: Flat[]) {
    setWatching(rows);
    try { sessionStorage.setItem(key, JSON.stringify(rows)); } catch { setTemporary(true); }
  }
  useEffect(() => {
    if (!watching.length) return;
    const controller = new AbortController();
    async function refresh() {
      if (document.hidden) return;
      const result = await Promise.all(watching.map(async ({ id }) => {
        try {
          const res = await fetch('/api/listings/' + id, { signal: controller.signal, cache: 'no-store' });
          if (res.status === 404) return [id, 'Listing unavailable'];
          if (!res.ok) throw new Error();
          const ad = await res.json();
          // Without a ranking, a linked ad's tenancy or price is missing. That is no change of terms.
          if (ad.ranking_pending) throw new Error();
          return [id, watchTerms(ad)];
        } catch { return [id, 'Check failed']; }
      }));
      if (!controller.signal.aborted) setLatest(Object.fromEntries(result));
    }
    void refresh();
    const timer = setInterval(refresh, 300000);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      controller.abort();
      clearInterval(timer);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [watching]);

  if (!current && !watching.length) return null;
  return <section aria-label="Watched apartments">
    <h2>Watch for changes</h2>
    <p>Keep up to five ads in this tab. This page checks the latest stored prices and handover terms every five minutes while visible. An unavailable ad doesn’t confirm a sale.</p>
    {temporary && <p>Tab storage unavailable. Your list will clear when you leave this page.</p>}
    {current && watching.length < 5 && !watching.some(row => row.id === current.id) &&
      <button type="button" onClick={() => save([...watching, { id: current.id, label: current.label, terms: watchTerms(current) }])}>Watch this listing</button>}
    <ul aria-live="polite">{watching.map(row => <li key={row.id} className={styles.watch}>
      <div>
        <a href={'/buyer-check?listing=' + row.id}>{row.label}</a>
        <p>{latest[row.id] && latest[row.id] !== row.terms ? <><s>{row.terms}</s><br /><strong>{latest[row.id]}</strong></> : row.terms}</p>
      </div>
      <button type="button" onClick={() => save(watching.filter(item => item.id !== row.id))}>Remove</button>
    </li>)}</ul>
  </section>;
}
