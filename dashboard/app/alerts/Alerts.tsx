'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { DistrictSelect } from '@/components/DistrictSelect';
import { describeFilters, readSearch, selectionLabels, type AlertFilters, type Selection } from '@/lib/coop-alert';
import { MAX_CONTRIBUTION_EUR } from '@/lib/coop-limits';
import { AlertAccess, SignOut } from '@/components/AlertAccess';
import { useProfilePro } from '@/components/AccountStatus';
import '../mcp/mcp.css';
import { normalizeAlertKeywords } from '@/lib/alert-test';

/** Alert dashboard: create a watch on builder-direct MyGEWO rentals or the
 * private-tenant handover feed, then choose where hits land.
 *
 * Client component because the whole page is a form with live feedback, and the
 * create/delete round trips need to update the list without a reload — a co-op
 * alert is usually set up in a hurry. */

type Alert = {
  _id: string;
  kind: string;
  keywords?: string[] | null;
  keyword?: string | null;
  filters?: AlertFilters | null;
  email: string | null;
  telegram_chat_id: string | null;
  confirmed: boolean;
  confirmation_status?: string | null;
  created_at: string | null;
};

function emailLabel(alert: Alert) {
  if (alert.confirmed) return 'Email';
  switch (alert.confirmation_status) {
    case 'pending': return 'Email (confirmation queued)';
    case 'sending': return 'Email (sending confirmation)';
    case 'retrying': return 'Email (retrying confirmation)';
    case 'sent': return 'Email (check your inbox)';
    case 'failed': return 'Email (confirmation failed — check the address and recreate this alert)';
    default: return 'Email (unconfirmed)';
  }
}

const inputCls =
  'block w-full mt-1 rounded-lg border border-neutral-300 bg-white px-3 py-2 text-base font-normal text-neutral-900';

/** "Ablöse, Nachmieter , " → ["Ablöse", "Nachmieter"]. Split on the comma only:
 * a space is legitimate inside a key ("Nachmieter gesucht"). */
function parseKeywords(raw: string): string[] {
  return raw.split(',').map((k) => k.trim()).filter(Boolean).slice(0, 10);
}

/** Blank stays undefined rather than becoming 0 — an unset gate must pass
 * everything, and `max_price: 0` would match nothing at all. */
function num(raw: string): number | undefined {
  const v = Number(raw);
  return raw.trim() && Number.isFinite(v) ? v : undefined;
}

/** The keys an alert watches, tolerating records that only have the old scalar. */
function keysOf(a: Alert): string[] {
  return normalizeAlertKeywords(a);
}

function stringList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => (
    typeof item === 'string' && item.length > 0
  ));
}

function errorMessages(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.map((item) => {
    if (typeof item === 'string') return item;
    if (item && typeof item === 'object' && 'message' in item
      && typeof item.message === 'string') {
      return item.message;
    }
    return '';
  }).filter(Boolean);
}

export function Alerts({ offer, locked }: { offer: { checkout: boolean; remaining: number | null }; locked: boolean }) {
  const profilePro = useProfilePro();
  const [alerts, setAlerts] = useState<Alert[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const latestLoad = useRef(0);
  const [keyword, setKeyword] = useState('');
  const [search, setSearch] = useState<{ transfers: boolean; selection: Selection }>();
  // The default source is already scoped to builder-direct MyGEWO rentals. The
  // checkbox opts into the separate private-tenant handover rubric.
  const [privateOnly, setPrivateOnly] = useState(false);
  const [minArea, setMinArea] = useState('');
  const [maxArea, setMaxArea] = useState('');
  const [minRooms, setMinRooms] = useState('');
  const [maxRooms, setMaxRooms] = useState('');
  const [district, setDistrict] = useState('');
  const [maxContribution, setMaxContribution] = useState('');
  const [maxPrice, setMaxPrice] = useState('');
  const [email, setEmail] = useState('');
  const [chatId, setChatId] = useState('');
  const [status, setStatus] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [access, setAccess] = useState<'loading' | 'member' | 'locked' | 'error'>(locked ? 'locked' : 'loading');

  const load = useCallback(async (cursor?: string) => {
    const request = ++latestLoad.current;
    setLoadingMore(Boolean(cursor));
    try {
      if (!cursor) {
        const session = await fetch('/api/me', { cache: 'no-store' });
        if (!session.ok) throw new Error();
        const member = (await session.json()).is_pro;
        if (request !== latestLoad.current) return;
        if (!member) return setAccess('locked');
      }
      const query = cursor ? '?cursor=' + encodeURIComponent(cursor) : '';
      const res = await fetch('/api/saved-searches/alert' + query, { cache: 'no-store' });
      if (request !== latestLoad.current) return;
      if (res.status === 402) return setAccess('locked');
      if (!res.ok) throw new Error();
      const json = await res.json();
      if (request !== latestLoad.current) return;
      if (!Array.isArray(json.items)) throw new Error();
      setAlerts(previous => cursor ? [...previous, ...json.items] : json.items);
      setNextCursor(json.next_cursor ?? null);
      setAccess('member');
    } catch {
      if (request === latestLoad.current) setAccess('error');
    } finally {
      if (request === latestLoad.current) setLoadingMore(false);
    }
  }, []);

  useEffect(() => {
    const { transfers, selection, district, fields } = readSearch();
    setPrivateOnly(transfers);
    setDistrict(district);
    setSearch({ transfers, selection });
    setMinArea(fields.min_area);
    setMaxArea(fields.max_area);
    setMinRooms(fields.min_rooms);
    setMaxRooms(fields.max_rooms);
    setMaxPrice(fields.max_price);
    setMaxContribution(fields.max_contribution);
    // The server already found no membership, and crawlers cannot call /api/.
    if (!locked) void load();
  }, [load, locked]);

  // Keep the budget with its inputs. Restore the other criteria only on their original feed.
  const selection: Selection = search?.transfers === privateOnly
    ? { ...search.selection } : { strict_budget: search?.selection.strict_budget };
  // A half-room edit is an exact limit even after switching back to this feed.
  if ([minRooms, maxRooms].some(value => !Number.isInteger(Number(value)))) delete selection.rounded_rooms;
  const filters: AlertFilters = {
    ...selection,
    min_area: num(minArea), max_area: num(maxArea),
    min_rooms: num(minRooms), max_rooms: num(maxRooms),
    max_price: num(maxPrice), max_contribution: num(maxContribution),
    district: district || undefined,
  };
  const labels = selectionLabels(selection);

  async function create(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setStatus(null);
    try {
      const res = await fetch('/api/saved-searches/alert', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          // 'mygewo' is all builder-direct units; the checkbox opts into the
          // rubric-gated private-tenant handover feed.
          kind: privateOnly ? 'coop_private' : 'mygewo',
          keywords: parseKeywords(keyword),
          filters,
          email: email || undefined,
          telegram_chat_id: chatId || undefined,
          frequency: 'instant',
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (res.status === 402) return setAccess('locked');
      if (res.ok) {
        setStatus(json.message ?? 'Alert created.');
        setKeyword('');
        setSearch(undefined);
        setMinArea('');
        setMaxArea('');
        setMinRooms('');
        setMaxRooms('');
        setMaxPrice('');
        setMaxContribution('');
        setEmail('');
        setChatId('');
        void load();
      } else {
        setStatus(json.error ?? 'Could not create the alert.');
      }
    } catch {
      setStatus('Network error — please try again.');
    } finally {
      setBusy(false);
    }
  }

  async function remove(id: string) {
    setStatus(null);
    try {
      const res = await fetch(
        `/api/saved-searches/alert?id=${encodeURIComponent(id)}`,
        { method: 'DELETE' });
      if (res.status === 402) return setAccess('locked');
      if (res.ok) {
        void load();
      } else {
        const json = await res.json().catch(() => ({}));
        setStatus(json.error ?? 'Delete failed.');
      }
    } catch {
      setStatus('Network error while deleting.');
    }
  }

  /** Prove each configured notification channel now, rather than discovering at
   * 02:00 that every hit was sent somewhere the provider cannot reach. */
  async function sendTest(id: string) {
    setStatus(null);
    try {
      const res = await fetch('/api/saved-searches/alert/test', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id }),
      });
      const json = await res.json().catch(() => ({}));
      if (res.status === 402) return setAccess('locked');
      const sentChannels = stringList(json.sentChannels);
      const channels = sentChannels.length ? sentChannels : stringList(json.channels);
      const failedChannels = stringList(json.failedChannels);
      const structuredErrors = errorMessages(json.errors);
      const message = res.ok
        ? (typeof json.message === 'string' ? json.message : 'Test notification completed.')
        : (typeof json.error === 'string' ? json.error : 'Test failed.');
      const warning = typeof json.warning === 'string' ? json.warning : '';
      const errorDetails = structuredErrors.join(' ');
      const statusParts = [
        message,
        channels.length ? `Sent via ${channels.join(' and ')}.` : '',
        failedChannels.length ? `Failed channels: ${failedChannels.join(' and ')}.` : '',
        errorDetails && !message.includes(errorDetails) ? errorDetails : '',
        warning,
      ].filter(Boolean);
      setStatus(statusParts.join(' '));
    } catch {
      setStatus('Network error during the test.');
    }
  }

  if (access === 'locked') return <AlertAccess onAccess={load} filters={filters} transfers={privateOnly} offer={offer} />;
  if (access !== 'member') return <main id="top" className="wrap py-12" role="main">
    {access === 'loading' ? <p role="status">Checking membership…</p> : <>
      <p role="alert">Could not load your alerts.</p>
      <button type="button" className="underline" onClick={() => void load()}>Try again</button>
    </>}
  </main>;

  return (
    <main id="top" tabIndex={-1} className="mx-auto max-w-2xl px-4 py-8" data-testid="alerts-page">
      <div className="flex items-center justify-between gap-3">
        <p className="mb-5">Buying a home? <a className="underline" href="/dashboard">Save a search</a> and choose “Get daily email” for free alerts about new homes for sale.</p>
        <h1 className="text-3xl font-medium tracking-tight">Co-op alerts</h1>
        <SignOut />
      </div>
      <p className="mt-2 text-sm text-neutral-600">Pro · <a className="underline" href="/mcp/account">{profilePro ? 'MCP key' : 'MCP keys & billing'}</a></p>

      <form
        onSubmit={create}
        data-testid="alert-form"
        className="mt-6 space-y-4 text-sm"
      >
        <fieldset>
          <legend className="sr-only">Source</legend>
          <div className="grid grid-cols-2 rounded-xl bg-neutral-100 p-1 gap-1">
            {['Developer offers', 'Private transfers'].map((label, index) => (
              <label key={label} className="cursor-pointer">
                <input type="radio" name="feed" className="peer sr-only" checked={privateOnly === Boolean(index)}
                  data-testid={index ? 'alert-private-only' : 'alert-builder'} onChange={() => setPrivateOnly(Boolean(index))} />
                <span className="flex items-center justify-center min-h-11 rounded-lg font-medium peer-checked:bg-[var(--p-card)] peer-checked:shadow-sm peer-focus-visible:ring-2 peer-focus-visible:ring-red-600">
                  {label}
                </span>
              </label>
            ))}
          </div>
        </fieldset>
        {labels.length > 0 && <div className="flex items-start gap-3 justify-between">
          <p className="break-words min-w-0"><strong>Search filters</strong><br />{labels.join(' · ')}</p>
          <button type="button" className="underline shrink-0" onClick={() => setSearch({
            transfers: privateOnly, selection: { strict_budget: selection.strict_budget, rounded_rooms: selection.rounded_rooms },
          })}>Remove filters</button>
        </div>}
        <label className="block">District
          <DistrictSelect allLabel="All Vienna" value={district} onChange={event => setDistrict(event.target.value)} className={inputCls} />
        </label>
        <div className="grid grid-cols-2 gap-3">
          {[
            { id: 'max-price', label: 'Max rent (€/month)', value: maxPrice, set: setMaxPrice, step: 0.01 },
            { id: 'max-contribution', label: 'Max contribution (€)', value: maxContribution, set: setMaxContribution, step: 0.01, max: MAX_CONTRIBUTION_EUR },
            { id: 'min-area', label: 'Size from (m²)', value: minArea, set: setMinArea },
            { id: 'max-area', label: 'Size to (m²)', value: maxArea, set: setMaxArea },
            { id: 'min-rooms', label: 'Rooms from', value: minRooms, set: setMinRooms, step: selection.rounded_rooms ? 1 : 0.5 },
            { id: 'max-rooms', label: 'Rooms to', value: maxRooms, set: setMaxRooms, step: selection.rounded_rooms ? 1 : 0.5 },
          ].map(({ id, label, value, set, step, max }) => (
            <label key={id}>
              {label}
              <input type="number" min="0" max={max} step={step} placeholder="Any" value={value}
                onChange={(e) => set(e.target.value)}
                data-testid={`alert-${id}`} className={inputCls} />
            </label>
          ))}
        </div>
        {selection.rounded_rooms && <p className="text-neutral-600">Room counts round to the nearest whole room, as in your search.</p>}
        <label className="block">Keywords
          <input type="text" value={keyword} onChange={e => setKeyword(e.target.value)}
            placeholder="Balkon, Terrasse" data-testid="alert-keywords" className={inputCls} />
        </label>
        <p className="text-neutral-600">Any comma-separated keyword can match. {selection.strict_budget && (maxPrice || maxContribution)
          ? 'Offers must state each amount you limit. Other missing details are flagged as unverified.'
          : 'Missing listing details are flagged as unverified.'}</p>
        <fieldset className="border-t border-neutral-300 pt-5">
          <legend className="pr-3 text-lg font-medium">Where to send alerts</legend>
          <div className="grid gap-3 sm:grid-cols-2">
            <label>Email
              <input type="email" value={email} onChange={(e) => setEmail(e.target.value)}
                data-testid="alert-email" className={inputCls} />
            </label>
            <label>Telegram chat ID
              <input type="text" value={chatId} onChange={(e) => setChatId(e.target.value)}
                placeholder="e.g. -1001234567890" data-testid="alert-chatid" className={inputCls} />
            </label>
          </div>
          <p className="mt-3 text-neutral-600">
            Confirm your email or <a className="underline" href="/api/saved-searches/alert/telegram" target="_blank" rel="noopener noreferrer">start the Telegram bot</a> and enter your numeric chat ID from @userinfobot. Use only a destination you control.{' '}
            <a className="underline" href="/legal#privacy">How we use your contact details</a>
          </p>
        </fieldset>
        <button
          type="submit"
          disabled={busy}
          data-testid="alert-submit"
          className="rounded-lg bg-[var(--p-ink)] px-5 py-3 text-base font-medium text-[var(--p-bg)] disabled:opacity-60"
        >
          {busy ? 'Saving…' : 'Create alert'}
        </button>
        {status && (
          <p data-testid="alert-status" className="text-sm text-[var(--p-ink)]">
            {status}
          </p>
        )}
      </form>

      <h2 className="mt-8 text-lg font-semibold text-[var(--p-ink)]">Your alerts</h2>
      {alerts.length === 0 ? (
        <p data-testid="alerts-empty" className="mt-2 text-sm text-[var(--p-muted)]">
          No alerts created yet.
        </p>
      ) : (
        <ul className="mt-2 space-y-2" data-testid="alerts-list">
          {alerts.map((a) => (
            <li
              key={a._id}
              data-testid="alert-item"
              className="rounded-lg border border-[var(--rule)] bg-white px-4 py-3 text-sm"
            >
              <span className="font-medium text-[var(--p-ink)]">
                {a.kind === 'coop_private' ? 'Private transfers' : a.kind === 'mygewo' ? 'Developer offers' : 'Listings'}
                {keysOf(a).length > 0 && ' · ' + keysOf(a).join(', ')}
              </span>
              {describeFilters(a.filters) && (
                <span className="text-[var(--p-muted)]">
                  {' · '}{describeFilters(a.filters)}
                </span>
              )}
              <span className="text-[var(--p-muted)]">
                {' · '}
                {a.telegram_chat_id ? 'Telegram' : null}
                {a.telegram_chat_id && a.email ? ' + ' : null}
                {a.email ? emailLabel(a) : null}
              </span>
              <span className="ml-2 inline-flex gap-2">
                <button
                  type="button"
                  data-testid="alert-test"
                  onClick={() => void sendTest(a._id)}
                  className="rounded border border-[var(--rule)] px-2 py-1 text-xs text-[var(--p-ink)]"
                >
                  Test notification
                </button>
                <button
                  type="button"
                  data-testid="alert-delete"
                  onClick={() => void remove(a._id)}
                  className="rounded border border-[var(--rule)] px-2 py-1 text-xs text-[var(--p-action)]"
                >
                  Delete
                </button>
              </span>
            </li>
          ))}
        </ul>
      )}
      {nextCursor && (
        <button type="button" className="mt-3 py-2 text-sm underline" disabled={loadingMore}
          onClick={() => void load(nextCursor)}>
          {loadingMore ? 'Loading…' : 'Load more alerts'}
        </button>
      )}
    </main>
  );
}
