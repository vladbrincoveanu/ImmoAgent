'use client';

import { useCallback, useEffect, useState } from 'react';
import { normalizeAlertKeywords } from '@/lib/alert-test';

/** Alert dashboard: create a watch on builder-direct MyGEWO rentals or the
 * private-tenant handover feed, then choose where hits land.
 *
 * Client component because the whole page is a form with live feedback, and the
 * create/delete round trips need to update the list without a reload — a co-op
 * alert is usually set up in a hurry. */

type AlertFilters = {
  min_area?: number; max_area?: number;
  min_rooms?: number; max_rooms?: number;
  max_price?: number;
};

type Alert = {
  _id: string;
  kind: string;
  keywords?: string[] | null;
  keyword?: string | null;
  filters?: AlertFilters | null;
  email: string | null;
  telegram_chat_id: string | null;
  confirmed: boolean;
  created_at: string | null;
};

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

function describeFilters(f: Alert['filters']): string {
  if (!f) return '';
  const parts: string[] = [];
  if (f.min_area || f.max_area) parts.push(`${f.min_area ?? '–'}–${f.max_area ?? '–'} m²`);
  if (f.min_rooms || f.max_rooms) parts.push(`${f.min_rooms ?? '–'}–${f.max_rooms ?? '–'} rm`);
  if (f.max_price) parts.push(`≤ ${f.max_price} €`);
  return parts.join(' · ');
}

export default function AlertsPage() {
  const [alerts, setAlerts] = useState<Alert[]>([]);
  const [keyword, setKeyword] = useState('');
  // The default source is already scoped to builder-direct MyGEWO rentals. The
  // checkbox opts into the separate private-tenant handover rubric.
  const [privateOnly, setPrivateOnly] = useState(false);
  const [minArea, setMinArea] = useState('');
  const [maxArea, setMaxArea] = useState('');
  const [minRooms, setMinRooms] = useState('');
  const [maxRooms, setMaxRooms] = useState('');
  const [maxPrice, setMaxPrice] = useState('');
  const [email, setEmail] = useState('');
  const [chatId, setChatId] = useState('');
  const [status, setStatus] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [loaded, setLoaded] = useState(false);

  const load = useCallback(async () => {
    try {
      const res = await fetch('/api/saved-searches/alert', { cache: 'no-store' });
      if (res.ok) {
        const json = await res.json();
        setAlerts(Array.isArray(json.items) ? json.items : []);
      }
    } catch {
      // A failed list must not blank the create form — the user can still add one.
    } finally {
      setLoaded(true);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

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
          filters: {
            min_area: num(minArea), max_area: num(maxArea),
            min_rooms: num(minRooms), max_rooms: num(maxRooms),
            max_price: num(maxPrice),
          },
          email: email || undefined,
          telegram_chat_id: chatId || undefined,
          frequency: 'instant',
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (res.ok) {
        setStatus(json.message ?? 'Alert created.');
        setKeyword('');
        setMinArea('');
        setMaxArea('');
        setMinRooms('');
        setMaxRooms('');
        setMaxPrice('');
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

  return (
    <main id="top" tabIndex={-1} className="mx-auto max-w-2xl px-4 py-8" data-testid="alerts-page">
      <h1 className="text-3xl font-medium tracking-tight">Alerts</h1>
      <p className="mt-1 text-sm text-[#6B6B6B]">
        Alerts on newly posted co-op ads. cron-job.org triggers the poll every minute;
        expect 2–3&nbsp;min from the ad going live to a Telegram or email notification.
      </p>

      <form
        onSubmit={create}
        data-testid="alert-form"
        className="mt-6 space-y-4 text-sm"
      >
        <label className="block font-medium">Keywords
          <input
            type="text"
            value={keyword}
            onChange={(e) => setKeyword(e.target.value)}
            placeholder="Ablöse, Nachmieter, 1100"
            aria-label="Keywords"
            data-testid="alert-keywords"
            className={inputCls}
          />
        </label>
        <p className="text-neutral-600">
          Separate keywords with commas. A match in the title or description is enough.
          Leave this blank to receive every match.
        </p>

        <label className="flex items-start gap-2 text-sm text-[#2D2D2D]">
          <input
            type="checkbox"
            checked={privateOnly}
            onChange={(e) => setPrivateOnly(e.target.checked)}
            data-testid="alert-private-only"
            className="mt-0.5"
          />
          <span>
            Private tenant handover only
            <span className="block text-neutral-600">
              Look for tenants passing on a co-op flat. Leave unchecked for rentals from developers on MyGEWO.
            </span>
          </span>
        </label>

        <div className="grid grid-cols-2 gap-3">
          {[
            { id: 'min-area', label: 'Size from (m²)', value: minArea, set: setMinArea },
            { id: 'max-area', label: 'Size to (m²)', value: maxArea, set: setMaxArea },
            { id: 'min-rooms', label: 'Rooms from', value: minRooms, set: setMinRooms, step: 0.5 },
            { id: 'max-rooms', label: 'Rooms to', value: maxRooms, set: setMaxRooms, step: 0.5 },
            { id: 'max-price', label: 'Max price (€)', value: maxPrice, set: setMaxPrice },
          ].map(({ id, label, value, set, step }) => (
            <label key={id} className={id === 'max-price' ? 'col-span-2' : undefined}>
              {label}
              <input type="number" min="0" step={step} value={value}
                onChange={(e) => set(e.target.value)}
                data-testid={`alert-${id}`} className={inputCls} />
            </label>
          ))}
        </div>
        <p className="text-neutral-600">
          All filters are optional. If a listing leaves out a detail, you’ll still get the alert with that detail marked as unverified.
        </p>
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
            Choose at least one channel. Confirm your email to receive alerts by email.
            For Telegram, get your numeric chat ID from @userinfobot. Keep your bot token private.
          </p>
        </fieldset>
        <button
          type="submit"
          disabled={busy}
          data-testid="alert-submit"
          className="rounded-lg bg-[#171716] px-5 py-3 text-base font-medium text-white disabled:opacity-60"
        >
          {busy ? 'Saving…' : 'Create alert'}
        </button>
        {status && (
          <p data-testid="alert-status" className="text-sm text-[#2D2D2D]">
            {status}
          </p>
        )}
      </form>

      <h2 className="mt-8 text-lg font-semibold text-[#171716]">Active alerts</h2>
      {!loaded ? (
        <p className="mt-2 text-sm text-[#6B6B6B]">Loading…</p>
      ) : alerts.length === 0 ? (
        <p data-testid="alerts-empty" className="mt-2 text-sm text-[#6B6B6B]">
          No alerts created yet.
        </p>
      ) : (
        <ul className="mt-2 space-y-2" data-testid="alerts-list">
          {alerts.map((a) => (
            <li
              key={a._id}
              data-testid="alert-item"
              className="rounded-lg border border-[#E8E4E0] bg-white px-4 py-3 text-sm"
            >
              <span className="font-medium text-[#171716]">
                {keysOf(a).join(', ') || '(all hits)'}
              </span>
              {describeFilters(a.filters) && (
                <span className="text-[#6B6B6B]">
                  {' · '}{describeFilters(a.filters)}
                </span>
              )}
              <span className="text-[#6B6B6B]">
                {' · '}
                {a.telegram_chat_id ? 'Telegram' : null}
                {a.telegram_chat_id && a.email ? ' + ' : null}
                {a.email ? `Email${a.confirmed ? '' : ' (unconfirmed)'}` : null}
              </span>
              <span className="ml-2 inline-flex gap-2">
                <button
                  type="button"
                  data-testid="alert-test"
                  onClick={() => void sendTest(a._id)}
                  className="rounded border border-[#E8E4E0] px-2 py-1 text-xs text-[#171716]"
                >
                  Test notification
                </button>
                <button
                  type="button"
                  data-testid="alert-delete"
                  onClick={() => void remove(a._id)}
                  className="rounded border border-[#E8E4E0] px-2 py-1 text-xs text-[#B23A3A]"
                >
                  Delete
                </button>
              </span>
            </li>
          ))}
        </ul>
      )}
    </main>
  );
}
