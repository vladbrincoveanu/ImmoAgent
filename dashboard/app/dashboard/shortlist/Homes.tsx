'use client';

import { useEffect, useState } from 'react';
import { ChoiceButtons, Note, useShortlist } from '@/components/Shortlist';
import type { ListingDetail } from '@/lib/types';
import { moveInStatus } from '@/lib/purchase-tenure';
import { eur } from '@/lib/financing';
import { site } from '@/lib/site';

function Home({ id, shared }: { id: string; shared: boolean }) {
  const [row, set] = useState<ListingDetail | null>();
  useEffect(() => {
    const controller = new AbortController();
    fetch('/api/listings/' + id, { signal: controller.signal }).then(r => r.ok ? r.json() : null)
      .then(data => { if (!controller.signal.aborted) set(data); })
      .catch(() => { if (!controller.signal.aborted) set(null); });
    return () => controller.abort();
  }, [id]);
  return <article className="rounded-xl border p-4">
    {row ? <>
      <a className="line-clamp-2 font-semibold underline" href={'/dashboard/listings/' + id}>{row.title}</a>
      <p className="mt-3 text-lg">{row.price_total ? eur(row.price_total) : 'Price unconfirmed'} · {row.bezirk}</p>
      <p>{row.area_m2} m² · {row.rooms ?? 'Unknown'} rooms</p>
      <p>{moveInStatus(row)}</p>
      {row.ranking_pending && <p>Rankings are being prepared. Another ad for this home may disclose a tenancy or a different price.</p>}
      <p>{row.ubahn_walk_minutes == null ? 'U-Bahn walk unknown' : row.ubahn_walk_minutes + ' min to U-Bahn'}</p>
    </> : <p>{row === undefined ? 'Checking availability…' : 'Ad no longer available'}</p>}
    <ChoiceButtons id={id} hide={false} />
    {!shared && <Note id={id} />}
  </article>;
}

export default function Shortlist() {
  const { saved } = useShortlist();
  const [shared, show] = useState<string[]>();
  const [link, setLink] = useState('');
  useEffect(() => {
    function open() {
      const ids = location.hash.slice(1).split(',').filter(id => /^[a-f0-9]{24}$/.test(id));
      show(ids.length ? [...new Set(ids)] : undefined);
    }
    open();
    window.addEventListener('hashchange', open);
    return () => window.removeEventListener('hashchange', open);
  }, []);
  const ids = shared ?? saved;
  return <main className="wrap py-10">
    <a className="underline" href="/dashboard">← Listings</a>
    <h1 className="text-3xl my-4">{shared ? 'Shared shortlist' : 'Your shortlist'}</h1>
    <p>{shared ? 'Heart a home to keep it on this device.' : 'Saved on this device. Shared links include only the selected homes. Notes stay private.'}</p>
    {ids.length > 0 && <button className="border rounded px-4 py-2 my-3" onClick={async () => {
      const url = site + '/dashboard/shortlist#' + ids.join(',');
      try { await navigator.clipboard.writeText(url); setLink('Link copied'); }
      catch { setLink(url); }
    }}>Share shortlist</button>}
    {link && <p role="status" className="break-all">{link}</p>}
    <div className="mt-4 grid md:grid-cols-2 lg:grid-cols-3 gap-3">
      {ids.map(id => <Home key={id} id={id} shared={!!shared}/>)}
    </div>
    {!ids.length && <p>Use the heart on an apartment card to compare homes here.</p>}
  </main>;
}
