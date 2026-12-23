import { useEffect, useState } from 'react';

type Row = { query: string; clicks: number; impressions: number; ctr: number; position: number };
type Results = { status: 'ready'; startDate: string; endDate: string; rows: Row[] };
const messages = {
  connect: 'Connect an account with access to immo-wien.xyz. Google will ask for read-only access to Search Console.',
  unconfigured: 'Search Console needs Google sign-in configured on this site.',
  expired: 'Google access expired. Connect again to refresh the queries.',
  disabled: 'Enable the Search Console API in the Google Cloud project used for sign-in, then retry.',
  denied: 'This Google account could not read immo-wien.xyz. Check property access or connect another account.',
  limited: 'The request limit was reached. Try again later.',
  pending: 'This date has not started yet in Pacific time. Choose a longer period or check back later.',
  failed: 'Google queries are unavailable right now. Your conversion report is still available.',
  session: 'Your admin session changed. Reload the report to continue.',
};
type Report = Results | { status: keyof typeof messages };
const size = 10;
const number = new Intl.NumberFormat('en-GB');

function QueryTable({ result }: { result: Results }) {
  const [offset, setOffset] = useState(0);
  const { rows, startDate, endDate } = result;
  return <>
    <p className="!mb-3">{startDate}{startDate !== endDate && ' – ' + endDate} · Pacific time. Recent figures can change.</p>
    {!rows.length ? <p role="status">Google returned no visible queries. Try a longer period or more pages.</p> :
      <div className="report-table mb-3"><table aria-label="Google search queries" className="text-sm sm:text-base tabular-nums">
        <thead className="whitespace-nowrap"><tr><th>Query</th><th>Clicks</th><th>Impressions</th>
          <th><abbr title="Click-through rate">CTR</abbr></th><th>Avg. position</th></tr></thead>
        <tbody>{rows.slice(offset, offset + size).map(row => <tr key={row.query}>
          <th scope="row" className="font-medium min-w-40">{row.query}</th>
          <td>{number.format(row.clicks)}</td><td>{number.format(row.impressions)}</td>
          <td>{(100 * row.ctr).toFixed(1)}%</td><td>{row.position.toFixed(1)}</td>
        </tr>)}</tbody>
      </table></div>}
    {rows.length > size && <div className="flex flex-wrap gap-4 mb-4 items-center">
      <span aria-live="polite">{offset + 1}–{Math.min(offset + size, rows.length)} of {rows.length} queries</span>
      <button className="beta-link disabled:opacity-50" disabled={!offset} onClick={() => setOffset(offset - size)}>Previous</button>
      <button className="beta-link disabled:opacity-50" disabled={offset + size >= rows.length} onClick={() => setOffset(offset + size)}>Next</button>
    </div>}
  </>;
}

export function GoogleQueries({ marker, filters, source, callback }: {
  marker: string | null; filters: string; source: string; callback: string | null;
}) {
  const [report, setReport] = useState<Report>();
  const [refresh, setRefresh] = useState(0);
  const [long, setLong] = useState(false);
  useEffect(() => {
    if (!marker) return;
    const controller = new AbortController();
    const { signal } = controller;
    setReport(undefined);
    fetch('/api/admin/search-console?' + filters + (long ? '&long=1' : ''), {
      signal, headers: { 'X-Immo-Profile': marker }, cache: 'no-store', referrerPolicy: 'no-referrer',
    }).then(async res => {
      if (res.status === 403) return { status: 'session' } as const;
      if (!res.ok) throw new Error();
      return await res.json() as Report;
    }).then(data => {
      if (!signal.aborted) setReport(data);
    }).catch(() => {
      if (!signal.aborted) setReport({ status: 'failed' });
    });
    return () => controller.abort();
  }, [marker, filters, refresh, long]);

  const status = report?.status;
  const connect = status === 'connect' || status === 'expired' || status === 'denied';
  const controls = marker && status && status !== 'session' && status !== 'unconfigured';
  return <section id="google-queries" aria-label="Google Search Console" className="text-base border-t border-[var(--rule)] mt-6 pt-5">
    <h3 className="text-xl font-medium mb-2">Google search queries</h3>
    <p className="!mb-3">Up to 100 Google web searches by clicks for the selected landing pages. Google hides some queries. A phrase can’t be linked to a specific payment.</p>
    {marker && <label className="flex gap-2 items-center min-h-11 mb-2">
      <input type="checkbox" checked={long} onChange={e => setLong(e.target.checked)} />
      Only searches with 8 or more words
    </label>}
    {callback === 'cancelled' && <p role="status">Connection cancelled.</p>}
    {callback === 'failed' && <p role="status">The Google connection failed. Try connecting again.</p>}
    {!marker ? <p><a className="beta-link" href="/account">Sign in with an admin profile</a> to connect Search Console.</p>
      : !report ? <p role="status">Checking Search Console…</p>
      : report.status === 'ready' ? <QueryTable result={report} />
      : <p className="!mb-3" role="status">{messages[report.status]}</p>}
    {controls && <form method="post" action="/api/auth/google?search-console" className="flex flex-wrap gap-4 items-center">
      <input type="hidden" name="profile" value={marker} />
      <input type="hidden" name="filters" value={filters + '&source=' + source} />
      {connect && <button className="beta-button !min-h-10 !py-2 !px-4">Connect Search Console</button>}
      {!connect && <button type="button" className="beta-link" onClick={() => setRefresh(refresh + 1)}>
        {status === 'ready' ? 'Refresh queries' : 'Retry'}</button>}
      {status !== 'connect' && <button className="beta-link" name="action" value="disconnect">Disconnect</button>}
    </form>}
  </section>;
}
