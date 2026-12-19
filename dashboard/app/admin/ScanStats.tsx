'use client';

import { useEffect, useState } from 'react';

type Run = {
  started_at: string; finished_at: string; kind: string; ok: boolean; error: string | null; new: number; updated: number;
  publishers: Record<string, { returned: number; saved: number | null; healthy: boolean | null }>;
};
type Stats = {
  days: { date: string; publishers: Record<string, { new: number; removed: number }>; new: number; removed: number }[];
  runs: Run[];
  backlog: { publisher: string; active: number; checked: number; never: number; oldest: string | null }[];
};

const time = (value: string) => new Date(value).toLocaleString('en-GB');
const names = (rows: { publishers: object }[]) => [...new Set(rows.flatMap(row => Object.keys(row.publishers)))].sort();

function duration(run: Run) {
  const seconds = Math.round((Date.parse(run.finished_at) - Date.parse(run.started_at)) / 1000);
  if (!Number.isFinite(seconds)) return '—';
  return seconds < 60 ? `${seconds} s` : `${Math.floor(seconds / 60)} min ${seconds % 60} s`;
}

export function ScanStats({ marker }: { marker: string }) {
  const [stats, setStats] = useState<Stats>();
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    fetch('/api/admin/scan-stats', { cache: 'no-store', headers: { 'X-Immo-Profile': marker }, signal: controller.signal })
      .then(res => res.ok ? res.json() : Promise.reject())
      .then(setStats)
      .catch(() => { if (!controller.signal.aborted) setFailed(true); });
    return () => controller.abort();
  }, [marker]);

  const listed = stats ? names(stats.days) : [];
  const scanned = stats ? names(stats.runs) : [];
  return <section>
    <h2>Scan statistics</h2>
    {!stats ? <p role="status">{failed ? 'Scan statistics unavailable. Check your sign-in and reload.' : 'Loading scan statistics…'}</p> : <>
      <p>Days are in UTC. Publisher columns show new / removed listings.</p>
      <div className="report-table"><table className="tabular-nums break-normal">
        <caption>New and removed listings, last 14 days</caption>
        <thead><tr>
          <th scope="col">Day</th>{listed.map(name => <th scope="col" key={name}>{name} new / removed</th>)}
          <th scope="col">Total new</th><th scope="col">Total removed</th>
        </tr></thead>
        <tbody>{stats.days.map(day => <tr key={day.date}>
          <th scope="row">{day.date}</th>{listed.map(name => <td key={name}>{day.publishers[name]?.new ?? 0} / {day.publishers[name]?.removed ?? 0}</td>)}
          <td>{day.new}</td><td>{day.removed}</td>
        </tr>)}</tbody>
      </table></div>

      {stats.runs.length === 0 ? <p>Last 20 scan runs: none recorded yet.</p>
        : <div className="report-table"><table className="tabular-nums break-normal">
          <caption>Last 20 scan runs</caption>
          <thead><tr>
            {['Started', 'Kind', 'Duration', 'Result', 'New', 'Updated'].map(head => <th scope="col" key={head}>{head}</th>)}
            {scanned.map(name => <th scope="col" key={name}>{name} saved / returned</th>)}
          </tr></thead>
          <tbody>{stats.runs.map(run => <tr key={run.started_at}>
            <th scope="row">{time(run.started_at)}</th><td>{run.kind}</td><td>{duration(run)}</td>
            <td className={run.ok ? '' : 'bad'}>{run.ok ? 'OK' : run.error || 'Failed'}</td>
            <td>{run.new}</td><td>{run.updated}</td>
            {scanned.map(name => {
              const publisher = run.publishers[name];
              return publisher ? <td key={name} className={publisher.healthy === false ? 'bad' : ''}>
                {publisher.saved ?? '—'} / {publisher.returned}{publisher.healthy === false && ' unhealthy'}
              </td> : <td key={name}>—</td>;
            })}
          </tr>)}</tbody>
        </table></div>}

      <div className="report-table"><table className="tabular-nums break-normal">
        <caption>Re-check backlog</caption>
        <thead><tr>
          {['Publisher', 'Active listings', 'Checked in last 24 hours', 'Oldest check'].map(head => <th scope="col" key={head}>{head}</th>)}
        </tr></thead>
        <tbody>{stats.backlog.map(row => <tr key={row.publisher}>
          <th scope="row">{row.publisher}</th><td>{row.active}</td><td>{row.checked}</td>
          <td>{row.never || !row.oldest ? `${row.never} never checked` : time(row.oldest)}</td>
        </tr>)}</tbody>
      </table></div>
    </>}
  </section>;
}
