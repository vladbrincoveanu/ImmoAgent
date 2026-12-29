'use client';

import { useEffect, useRef, useState } from 'react';
import { ChoiceButtons, Note, useShortlist } from '@/components/Shortlist';
import type { ListingDetail } from '@/lib/types';
import { moveInStatus } from '@/lib/purchase-tenure';
import { buyerFinancing, eur, financingParams } from '@/lib/financing';
import { savedBatch, site } from '@/lib/site';

type Loaded = ListingDetail | 'removed' | 'failed';

/** Every home by ID, loaded in groups. */
function useHomes(ids: string[]) {
  const [homes, setHomes] = useState<Record<string, Loaded>>({});
  const asked = useRef(new Set<string>());
  useEffect(() => {
    const missing = ids.filter(id => !asked.current.has(id));
    for (let i = 0; i < missing.length; i += savedBatch) {
      const batch = missing.slice(i, i + savedBatch);
      batch.forEach(id => asked.current.add(id));
      fetch('/api/listings/saved?ids=' + batch.join(',')).then(r => r.ok ? r.json() : null).catch(() => null)
        .then(data => setHomes(known => ({ ...known, ...Object.fromEntries(batch.map(id => {
          const home = data?.homes?.[id];
          return [id, home === undefined ? 'failed' : home ?? 'removed'];
        })) })));
    }
  }, [ids]);
  return homes;
}

function Home({ id, shared, home }: { id: string; shared: boolean; home?: Loaded }) {
  const card = useRef<HTMLElement>(null);
  const [retried, set] = useState<Loaded>();
  const [attempt, setAttempt] = useState(0);
  const row = attempt ? retried : home;
  useEffect(() => {
    if (!attempt) return;
    const controller = new AbortController();
    fetch('/api/listings/' + id, { signal: controller.signal })
      .then(r => r.ok ? r.json() : r.status === 404 ? 'removed' : 'failed')
      .catch(() => 'failed')
      .then(result => { if (!controller.signal.aborted) set(result); });
    return () => controller.abort();
  }, [id, attempt]);
  function retry() {
    card.current?.focus(); // The button disappears while checking, so keep the keyboard position on this card.
    set(undefined);
    setAttempt(attempt + 1);
  }
  return <article ref={card} tabIndex={-1} className="rounded-xl border p-4">
    {typeof row === 'object' ? <>
      <a className="line-clamp-2 font-semibold underline" href={'/dashboard/listings/' + id}>{row.title}</a>
      <p className="mt-3 text-lg">{row.price_total ? eur(row.price_total) : 'Price unconfirmed'} · {row.bezirk}</p>
      <Costs row={row} />
      <p>{row.area_m2} m² · {row.rooms ?? 'Unknown'} rooms</p>
      <p>{moveInStatus(row)}</p>
      <p>{row.ubahn_walk_minutes == null ? 'U-Bahn walk unknown' : row.ubahn_walk_minutes + ' min to U-Bahn'}</p>
    </> : <p role="status">{row === 'removed' ? 'Ad no longer available'
      : row === 'failed' ? 'We could not check whether this ad is still available.' : 'Checking availability…'}</p>}
    {row === 'failed' && <button className="mt-3 rounded border px-3 py-2 text-sm" onClick={retry}>Try again</button>}
    <ChoiceButtons id={id} hide={false} />
    {!shared && <Note id={id} />}
  </article>;
}

// The same default estimate as a plain detail link. It never reads this device's cash settings.
function Costs({ row }: { row: ListingDetail }) {
  if (row.is_genossenschaft || row.coop_kind === 'private_transfer') return null;
  const total = row.package_eur;
  if (!total || total <= 0) return <p className="my-2 text-sm">Cash and monthly cost unavailable. The total price is not confirmed.</p>;
  const plan = buyerFinancing(total, financingParams(new URLSearchParams()), row.estimated_down_pct ?? undefined, row);
  const running = plan.complete_bill ? 'the advertised monthly bill'
    : (plan.estimated_running ? 'estimated running costs' : 'advertised running costs')
      + (plan.estimated_reserve ? ' and an estimated reserve' : ' and the advertised reserve');
  const loan = plan.building_loan_eur ? ' and the building loan of ' + eur(plan.building_loan_eur) : '';
  return <div className="my-2 tabular-nums">
    <p className="font-medium">Est. cash needed: {eur(plan.cash_needed_eur)}</p>
    <p className="font-medium">Est. monthly cost: {eur(plan.monthly_total_eur)}</p>
    <p className="text-xs text-neutral-600">
      {total !== row.price_total && eur(total) + ' with required extras. '}
      {plan.ltv_pct}% loan at {plan.annual_rate_pct}% over {plan.years} years. Cash includes fees and {plan.commission_free
        ? 'no agent commission' : 'an assumed 3.6% agent commission'}. Monthly cost includes {running}{loan}.
    </p>
  </div>;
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
  const homes = useHomes(ids);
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
      {ids.map(id => <Home key={id} id={id} shared={!!shared} home={homes[id]}/>)}
    </div>
    {!ids.length && <p>Use the heart on an apartment card to compare homes here.</p>}
  </main>;
}
