'use client';

import { useEffect, useRef, useState } from 'react';
import { useWatching } from '@/components/AccountStatus';
import { FavouriteButtons, useFavourites, type Favourite } from '@/components/Favourites';
import { ListingPhoto } from '@/components/ListingPhoto';
import { isPhotoUrl } from '@/lib/listing-photo';
import type { ListingDetail } from '@/lib/types';
import { moveInStatus } from '@/lib/purchase-tenure';
import { buyerFinancing, eur, financingParams } from '@/lib/financing';
import { applyEdit, isAdUrl, noTrack, phases, priceSince, steps, timeline, type Edit, type Track } from '@/lib/favourites';
import { site } from '@/lib/site';
import { SOURCE_LABELS } from '@/lib/utils';
import { Journey } from './Journey';
import { Details, Photos, type Advertised } from './Records';
import styles from './favourites.module.css';

/** A house, or a home outside Vienna, as /api/homes returns it. */
type AdHome = Pick<ListingDetail, 'title' | 'price_total' | 'area_m2' | 'rooms' | 'image_url' | 'price_sources' | 'bezirk' | 'source_enum'> &
  { url: string; place: string; kind: 'House' | 'Apartment'; status: string | null };
type Loaded = ListingDetail | AdHome | 'removed' | 'failed';
const day = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Europe/Vienna' });

function Home({ home, shared, hidden, track, onTrack, onLoad }: {
  home: Favourite; shared: boolean; hidden: boolean; track?: Track; onTrack: (edit: Edit) => void; onLoad: (row: Loaded) => void;
}) {
  const { id, since } = home;
  const list = useFavourites();
  const card = useRef<HTMLElement>(null);
  const [row, set] = useState<Loaded>();
  const [attempt, setAttempt] = useState(0);
  const [broken, setBroken] = useState(false);
  const watching = useWatching(id);
  useEffect(() => {
    const controller = new AbortController();
    fetch(isAdUrl(id) ? '/api/homes?url=' + encodeURIComponent(id) : '/api/listings/' + id, { signal: controller.signal })
      .then(r => r.ok ? r.json() : r.status === 404 ? 'removed' : 'failed')
      .catch(() => 'failed')
      .then(result => { if (!controller.signal.aborted) { set(result); onLoad(result); } });
    return () => controller.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, attempt]);
  function retry() {
    card.current?.focus(); // The button disappears while checking, so keep the keyboard position on this card.
    set(undefined);
    setAttempt(attempt + 1);
  }
  const found = typeof row === 'object' ? row : null;
  const name = found?.title || (isAdUrl(id) ? 'House' : 'Apartment');
  const change = priceSince(found?.price_sources, since);
  const photo = found?.image_url && isPhotoUrl(found.image_url) && !broken ? found.image_url : null;
  const page = isAdUrl(id) ? { href: id, target: '_blank', rel: 'noopener noreferrer', 'data-provider': true } : { href: '/dashboard/listings/' + id };
  return <article ref={card} tabIndex={-1} className={styles.home} hidden={hidden} aria-label={name}>
    <div className={styles.photo}>{photo ? <ListingPhoto src={photo} onPhotoError={() => setBroken(true)} /> : <span>{row ? 'No photo' : ''}</span>}</div>
    <div className={styles.facts}>
      {found ? <>
        <h2><a {...page} lang="de">{name}</a></h2>
        <p className={styles.price}>{found.price_total ? eur(found.price_total) : 'Price unconfirmed'}</p>
        {change && <p className={styles.change} data-down={change.now < change.then || undefined}>
          {eur(Math.abs(change.now - change.then))} {change.now < change.then ? 'less' : 'more'} than when you saved it</p>}
        <p>{[found.area_m2 && found.area_m2 + ' m²', (found.rooms ?? 'Unknown') + (found.rooms === 1 ? ' room' : ' rooms'),
          'place' in found ? found.kind + ' in ' + found.bezirk + ' ' + found.place : found.bezirk].filter(Boolean).join(' · ')}</p>
        {'place' in found ? found.status && <p>{found.status}</p> : <>
          <p>{moveInStatus(found)} · {found.ubahn_walk_minutes == null ? 'U-Bahn walk unknown' : found.ubahn_walk_minutes + ' min to U-Bahn'}</p>
          <Costs row={found} id={id} />
        </>}
      </> : <p role="status">{row === 'removed' ? 'Ad no longer available'
        : row === 'failed' ? 'We could not check whether this ad is still available.' : 'Checking availability…'}</p>}
      {row === 'failed' && <button type="button" className={styles.button} onClick={retry}>Try again</button>}
      <p className={styles.saved}>{[found && SOURCE_LABELS[found.source_enum], since && !shared && 'Saved ' + day.format(since)].filter(Boolean).join(' · ')}</p>
    </div>
    {!shared && track && <Journey name={name} ad={isAdUrl(id) ? id : found && 'url' in found && found.url || undefined}
      gone={row === 'removed'} track={track} save={onTrack} />}
    {!shared && track && <div className={styles.records}>
      <Details ad={advertised(found)} track={track} save={onTrack} />
      <Photos id={id} name={name} count={list.photos[id] ?? 0} onCount={count => list.countPhotos(id, count)} />
      <label className={styles.note}>Private note<textarea rows={1} maxLength={1500} value={list.notes[id] ?? ''}
        placeholder="Only on this device" onChange={event => list.note(id, event.target.value)} /></label>
    </div>}
    <footer>
      <FavouriteButtons id={id} hide={false} />
      {!shared && list.emails && !home.device && <Mute home={home} />}
      {!shared && watching && <p>You also <a href="/account#watching">watch this home</a>. A price drop sends one email, not two.</p>}
    </footer>
  </article>;
}

const advertised = (row: ListingDetail | AdHome | null): Advertised => !row ? {} : {
  price: row.price_total, area: row.area_m2, ...('place' in row ? { address: row.bezirk + ' ' + row.place } : {
    address: row.address || row.bezirk, energy_class: row.hwb_grade ?? row.energy_class, heating: row.hwb_value,
    monthly: row.monthly_charges_eur ?? (row.betriebskosten_estimated ? null : row.betriebskosten) }),
};

function Mute({ home }: { home: Favourite }) {
  const { post } = useFavourites();
  const [state, setState] = useState<'saving' | 'failed'>();
  return <label className={styles.check}>
    <input type="checkbox" checked={!home.muted} disabled={state === 'saving'} onChange={async event => {
      setState('saving');
      setState(await post({ id: home.id, muted: !event.target.checked }) === 'ok' ? undefined : 'failed');
    }} /> Email me price changes
    {state === 'failed' && <span role="alert">Couldn’t save that. Try again.</span>}
  </label>;
}

// The same default estimate as a plain detail link. It never reads this device's cash settings.
function Costs({ row, id }: { row: ListingDetail; id: string }) {
  if (row.is_genossenschaft || row.coop_kind === 'private_transfer') return null;
  const total = row.package_eur;
  if (!total || total <= 0) return <p>Cash and monthly cost unavailable. The total price is not confirmed.</p>;
  const plan = buyerFinancing(total, financingParams(new URLSearchParams()), row.estimated_down_pct ?? undefined, row);
  const running = plan.complete_bill ? 'the advertised monthly bill'
    : (plan.estimated_running ? 'estimated running costs' : 'advertised running costs')
      + (plan.estimated_reserve ? ' and an estimated reserve' : ' and the advertised reserve');
  const loan = plan.building_loan_eur ? ' and the building loan of ' + eur(plan.building_loan_eur) : '';
  return <div className={styles.costs}>
    <p>Est. cash needed: {eur(plan.cash_needed_eur)}</p>
    <p>Est. monthly cost: {eur(plan.monthly_total_eur)}</p>
    <small>
      {total !== row.price_total && eur(total) + ' with required extras. '}
      {plan.ltv_pct}% loan at {plan.annual_rate_pct}% over {plan.years} years. Cash includes fees and {plan.commission_free
        ? 'no agent commission' : 'an assumed 3.6% agent commission'}. Monthly cost includes {running}{loan}. <a href={'/buyer-check?listing=' + id}>Check before you offer</a>
    </small>
  </div>;
}

/** Where the list lives and which emails it sends. Each choice is the buyer's own. */
function Settings() {
  const list = useFavourites();
  const [state, setState] = useState<'saving' | 'full' | 'failed'>();
  const here = list.onlyHere;
  const run = async (work: () => Promise<string>) => {
    setState('saving');
    const result = await work();
    setState(result === 'ok' ? undefined : result === 'full' ? 'full' : 'failed');
  };
  if (!list.ready) return null;
  if (list.failed) return <p className={styles.settings} role="alert">We couldn’t check your account. This shows only what is saved on this device.</p>;
  if (!list.signedIn) return list.canSignIn ? <p className={styles.settings}>
    Saved on this device. <a href="/account">Sign in</a> to keep your favourites on every device{list.mail && ' and get an email when a price changes'}.
  </p> : <p className={styles.settings}>Saved on this device.</p>;
  return <div className={styles.settings}>
    {here > 0 && <p>Not in your account yet: {here} {here === 1 ? 'favourite' : 'favourites'} on this device.{' '}
      <button type="button" className={styles.button} disabled={state === 'saving'} onClick={() => run(list.move)}>Move to my account</button></p>}
    {(list.mail || list.emails) && <label className={styles.check}>
      <input type="checkbox" role="switch" checked={list.emails} disabled={state === 'saving'}
        onChange={event => { const emails = event.target.checked; void run(() => list.post({ emails })); }} />
      Email me when the price of a favourite in my account changes
    </label>}
    <p>Saved searches, watched homes and the weekly email are in <a href="/account">your account</a>.</p>
    {state && state !== 'saving' && <p role="alert">{state === 'full' ? 'Your account has no room for more favourites. Remove some first.' : 'Couldn’t save that. Try again.'}</p>}
  </div>;
}

const groups = ['Not contacted', ...phases, 'Not pursuing'] as const;
const groupOf = (track?: Track) => {
  const now = track && timeline(track).at(-1);
  return !now ? 'Not contacted' : steps[now.kind].phase ?? 'Not pursuing';
};

export default function Favourites() {
  const list = useFavourites();
  const { homes, marker, tracks, post, onlyHere } = list;
  const [shared, show] = useState<string[]>();
  const [link, setLink] = useState('');
  const [rows, setRows] = useState<Record<string, Loaded>>({});
  const [filter, setFilter] = useState('All');
  // What the account holds. Undefined while it loads, and null when it could not be read.
  const [account, setAccount] = useState<Record<string, Track> | null>();
  const [attempt, setAttempt] = useState(0);
  const [unsaved, setUnsaved] = useState(false);
  const edits = useRef(0);
  const moved = homes.filter(home => !home.device).length;
  useEffect(() => {
    function open() {
      const ids = location.hash.slice(1).split(',').map(id => { try { return decodeURIComponent(id); } catch { return ''; } })
        .filter(id => /^[a-f0-9]{24}$/.test(id) || isAdUrl(id)).slice(0, 100);
      show(ids.length ? [...new Set(ids)] : undefined);
    }
    open();
    window.addEventListener('hashchange', open);
    return () => window.removeEventListener('hashchange', open);
  }, []);
  useEffect(() => {
    if (!marker) return;
    const controller = new AbortController(), before = edits.current;
    fetch('/api/account/favourites', { cache: 'no-store', headers: { 'X-Immo-Profile': marker }, signal: controller.signal })
      .then(res => res.ok ? res.json() : null).catch(() => null)
      // An answer from before the latest step would hide it. Keep what is on screen when a later check fails.
      .then(found => { if (!controller.signal.aborted && edits.current === before) setAccount(old => found ?? old ?? null); });
    return () => controller.abort();
  }, [marker, moved, onlyHere, attempt]);
  useEffect(() => {
    // Another device may have recorded something since.
    const visible = () => { if (!document.hidden) setAttempt(n => n + 1); };
    document.addEventListener('visibilitychange', visible);
    return () => document.removeEventListener('visibilitychange', visible);
  }, []);

  const trackOf = (home: Favourite) => home.device ? tracks[home.id] ?? noTrack : account ? account[home.id] ?? noTrack : undefined;
  async function record(home: Favourite, edit: Edit) {
    setUnsaved(false);
    if (home.device) return list.editHere(home.id, edit);
    edits.current++;
    const before = account?.[home.id] ?? noTrack;
    setAccount(all => ({ ...all, [home.id]: applyEdit(all?.[home.id] ?? noTrack, edit) }));
    if (await post({ id: home.id, ...edit }) !== 'ok') {
      setAccount(all => ({ ...all, [home.id]: before }));
      setUnsaved(true);
    }
    setAttempt(n => n + 1); // A check that began before this was saved shows the old list.
  }

  const shownHomes: Favourite[] = shared?.map(id => ({ id })) ?? homes;
  const tags = new Map(shownHomes.map(home => {
    const row = rows[home.id];
    return [home.id, [groupOf(trackOf(home)), row === 'removed' && 'No longer advertised',
      typeof row === 'object' && priceSince(row.price_sources, home.since) && 'Price changed'].filter(Boolean)];
  }));
  const filters = ['All', 'Price changed', ...groups, 'No longer advertised'].map(name => ({
    name, count: name === 'All' ? shownHomes.length : [...tags.values()].filter(all => all.includes(name)).length,
  })).filter(({ count }) => count > 0);
  const active = filters.some(({ name }) => name === filter) ? filter : 'All';

  return <main id="top" tabIndex={-1} className={'wrap ' + styles.page}>
    <header>
      <h1>{shared ? 'Shared favourites' : 'Favourites'}</h1>
      {shownHomes.length > 0 && <button type="button" className={styles.button} onClick={async () => {
        const url = site + '/dashboard/favourites#' + shownHomes.map(home => encodeURIComponent(home.id)).join(',');
        try { await navigator.clipboard.writeText(url); setLink('Link copied. It holds only the homes, not your records.'); }
        catch { setLink(url); }
      }}>Share list</button>}
    </header>
    {link && <p role="status" className="break-all">{link}</p>}
    {shared ? <p>Heart a home to keep it in your own favourites. <a href="/dashboard/favourites" onClick={event => { event.preventDefault(); location.hash = ''; }}>Your favourites</a></p> : <>
      <Settings />
      {marker && account === null && <p role="alert">Couldn’t load what you recorded. <button type="button" className={styles.button}
        onClick={() => setAttempt(attempt + 1)}>Try again</button></p>}
      {unsaved && <p role="alert">Couldn’t save your last change. Try again.</p>}
      {filters.length > 2 && <div className={styles.filters} role="group" aria-label="Show">{filters.map(({ name, count }) =>
        <button key={name} type="button" aria-pressed={name === active} onClick={() => setFilter(name)}>{name} <span>{count}</span></button>)}</div>}
    </>}
    <div className={styles.list}>
      {shownHomes.map(home => <Home key={home.id} home={home} shared={!!shared} track={trackOf(home)}
        hidden={!shared && active !== 'All' && !tags.get(home.id)!.includes(active)}
        onTrack={edit => void record(home, edit)} onLoad={row => setRows(all => ({ ...all, [home.id]: row }))} />)}
    </div>
    {!shownHomes.length && !list.ready && <p role="status" className={styles.promise}>Loading your favourites…</p>}
    {!shownHomes.length && list.ready && <div className={styles.empty}>
      <h2>Save your first home</h2>
      <p>Select “Add to favourites” on an apartment or house. You can then follow its price here and record each step, from the first email to the contract.</p>
      <a className={styles.button} href="/dashboard">Browse apartments and houses</a>
    </div>}
    {!shared && shownHomes.length > 0 && <p className={styles.promise}>You record every step yourself. Immo-Wien never contacts an agent, makes an offer or applies for a loan for you.</p>}
  </main>;
}
