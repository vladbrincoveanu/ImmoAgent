'use client';

import { useEffect, useState } from 'react';

type Stats = { days: { date: string; counts: Record<string, number> }[]; totals: Record<string, number> };

const daily = [
  ['accounts', 'New accounts'], ['searches', 'Saved searches'], ['alerts', 'Alert subscriptions'],
  ['upgrades', 'Upgrade requests'], ['feedback', 'Feedback'], ['seats', 'New MCP seats'],
];
// Previews, quotes and market passes are deleted by the database when they expire.
const totals = [
  ['accounts', 'Accounts'],
  ['signedIn24h', 'Accounts signed in during the last 24 hours'],
  ['signedIn7d', 'Accounts signed in during the last 7 days'],
  ['signedIn30d', 'Accounts signed in during the last 30 days'],
  ['searches', 'Saved searches'],
  ['alerts', 'Alert subscriptions'],
  ['upgrades', 'Upgrade requests'],
  ['feedback', 'Feedback'],
  ['seats', 'MCP seats'],
  ['seatsPaid', 'MCP seats paid now'],
  ['seatsUsed7d', 'MCP seats used in the last 7 days'],
  ['calls', 'MCP calls on current seats'],
  ['previews', 'Shortlist previews (not yet expired)'],
  ['quotes', 'Shortlist quotes (not yet expired)'],
  ['orders', 'Shortlist orders'],
  ['saved', 'Shortlist saved searches'],
  ['passes', 'Market passes (not yet expired)'],
];

export function Usage({ marker }: { marker: string }) {
  const [stats, setStats] = useState<Stats>();
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    fetch('/api/admin/usage', { cache: 'no-store', headers: { 'X-Immo-Profile': marker }, signal: controller.signal })
      .then(res => res.ok ? res.json() : Promise.reject())
      .then(setStats)
      .catch(() => { if (!controller.signal.aborted) setFailed(true); });
    return () => controller.abort();
  }, [marker]);

  return <section>
    <h2>Usage</h2>
    {!stats ? <p role="status">{failed ? 'Usage unavailable. Check your sign-in and reload.' : 'Loading usage…'}</p> : <>
      <p>Days are in UTC. Only counts are shown. A row that is deleted later no longer counts, on its day or in the totals.</p>
      <div className="report-table"><table className="tabular-nums break-normal">
        <caption>Activity per day, last 14 days</caption>
        <thead><tr>
          <th scope="col">Day</th>{daily.map(([key, label]) => <th scope="col" key={key}>{label}</th>)}
        </tr></thead>
        <tbody>{stats.days.map(day => <tr key={day.date}>
          <th scope="row">{day.date}</th>{daily.map(([key]) => <td key={key}>{day.counts[key]}</td>)}
        </tr>)}</tbody>
      </table></div>

      <div className="report-table"><table className="tabular-nums break-normal">
        <caption>Totals</caption>
        <thead><tr><th scope="col">Metric</th><th scope="col">Now</th></tr></thead>
        <tbody>{totals.map(([key, label]) => <tr key={key}>
          <th scope="row">{label}</th><td>{stats.totals[key]}</td>
        </tr>)}</tbody>
      </table></div>
    </>}
    <p>Page views are counted by Vercel Analytics and are not stored here. <a className="beta-link"
      href="https://vercel.com/vladbrincoveanus-projects/immo-agent/analytics" target="_blank" rel="noreferrer">Open Vercel Analytics</a></p>
  </section>;
}
