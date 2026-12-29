'use client';

import { useEffect, useState } from 'react';
import type { conversionReport } from '@/lib/search-conversions';
import type { offerReport } from '@/lib/mcp/offer-reach';
import { SearchConversions } from './SearchConversions';

type Report = {
  conversions: Awaited<ReturnType<typeof conversionReport>>;
  views: number; requests: number; paid: number; capacity: number; used: number; monthlyEuro: number;
  offer: Awaited<ReturnType<typeof offerReport>>;
  sources: { source: string; visits: number; views: number; requests: number; checkouts: number; paid: number }[];
  feedback: { created_at: string; category: string; message: string; email?: string }[];
  buyers?: { email: string; created_at: string; proposed_eur: number }[];
  recent: {
    email: string; interest: string; source: string; created_at: string;
    mail?: { receipt?: { status: string }; owner?: { status: string } };
  }[];
};

const labels = { all: 'All offers', subscribe: 'Subscribe to Pro', explore: 'Explore Pro', waitlist: 'Join waitlist' };

function OfferReach({ report }: { report: Report }) {
  const [period, setPeriod] = useState(7);
  const { rows } = report.offer.find(item => item.period === period)!;
  return <section aria-label="Offer performance">
    <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-2 mb-4">
      <h2 className="!my-0">€{report.monthlyEuro} monthly offer</h2>
      <select aria-label="Offer period" value={period} onChange={e => setPeriod(Number(e.target.value))}
        className="rounded-lg border border-[var(--rule)] bg-[var(--p-card)] px-3 py-2 text-base">
        {report.offer.map(({ period }) => <option key={period} value={period}>{period === 1 ? 'Today' : `Last ${period} days`}</option>)}
      </select>
    </div>
    <div className="report-table mb-4"><table aria-label="Offer visitors and clicks" className="!min-w-0 text-sm sm:text-base tabular-nums">
      <thead><tr><th>Offer button</th><th>Saw price</th><th>Clicked</th><th>Click rate</th></tr></thead>
      <tbody>{rows.map(({ action, viewers, clickers }) => <tr key={action} className={action === 'all' ? 'font-semibold' : ''}>
        <th scope="row" className="font-medium">{labels[action]}</th><td>{viewers}</td><td>{clickers}</td>
        <td>{viewers ? (100 * clickers / viewers).toFixed(1) + '%' : '—'}</td>
      </tr>)}</tbody>
    </table></div>
    <p className="text-base">Each row counts a visitor once per day in Vienna. “All offers” also removes repeats across buttons. These are estimates. Someone who returns tomorrow can count again.</p>
    <details className="text-base">
      <summary className="cursor-pointer underline underline-offset-4">How we count views and clicks</summary>
      <p className="mt-3">At least half the price must be on screen for one continuous second in a visible tab. An earlier button click counts as a view too. The click rate is the share of viewers who pressed the button, even if they left before checkout. Subscribe includes “Abo starten”. We exclude signed-in admins and filter common bots.</p>
    </details>
  </section>;
}

async function loadReport(headers: HeadersInit, signal?: AbortSignal): Promise<Report> {
  const res = await fetch('/api/admin/demand', { cache: 'no-store', headers, signal });
  if (!res.ok) throw new Error();
  return res.json();
}

export function Demand({ marker, posthog }: { marker: string | null; posthog: boolean }) {
  const [report, setReport] = useState<Report>();
  const [message, setMessage] = useState('');
  useEffect(() => {
    if (!marker) return;
    const controller = new AbortController();
    loadReport({ 'X-Immo-Profile': marker }, controller.signal).then(data => {
      if (!controller.signal.aborted) setReport(data);
    }).catch(() => {
      if (!controller.signal.aborted) setMessage('Report unavailable. Check your sign-in and try again.');
    });
    return () => controller.abort();
  }, [marker]);
  if (marker && !report) return <p role="status">{message
    ? <>{message} <a className="beta-link" href="/admin/demand">Retry</a></> : 'Loading report…'}</p>;
  if (!report) return <form className="beta-form" onSubmit={async e => {
    e.preventDefault();
    const password = new FormData(e.currentTarget).get('password');
    e.currentTarget.reset();
    try {
      setReport(await loadReport({ Authorization: `Bearer ${password}` }));
    } catch { setMessage('Report unavailable. Check your admin password and try again.'); }
  }}>
    <label>Admin password<input required name="password" type="password" autoComplete="current-password" /></label>
    <button className="beta-button">View demand</button><p role="status">{message}</p>
  </form>;
  return <>
    <p className="text-base">Choose <strong>Campaigns</strong> under Traffic source to compare link tags and provider clicks.{' '}
      {posthog ? <><a className="beta-link" href="https://eu.posthog.com/" rel="noreferrer">Open PostHog EU</a> for visits with permission. Its totals may differ.</> :
        'PostHog is off. This report uses Immo-Wien’s own counts.'}</p>
    <SearchConversions days={report.conversions} marker={marker} />
    <OfferReach report={report} />
    <h2>All-time campaign totals</h2>
    <p>{report.views} offer views · {report.requests} unique waitlist emails · {report.paid} of {report.capacity} spots paid · {report.used} paying members have connected</p>
    <p>Signups per 100 views count unique waitlist emails against all offer views, including repeat visits. Checkout starts include abandoned sessions. Paid spots count current subscribers only.</p>
    <p>Visits show which post or link started a visit. They have only been counted since December 2026. Untagged links from Instagram, TikTok, Reddit, LinkedIn and X appear under the network’s name when the browser reports it. The other columns only know the link’s tag.</p>
    <div className="report-table"><table>
      <thead><tr>{['Source', 'Visits', 'Offer views', 'Waitlist', 'Signups / 100 views', 'Checkout starts', 'Paid spots'].map(h => <th key={h}>{h}</th>)}</tr></thead>
      <tbody>{report.sources.map(s => <tr key={s.source}><td>{s.source}</td><td>{s.visits}</td><td>{s.views}</td><td>{s.requests}</td>
        <td>{s.views ? (100 * s.requests / s.views).toFixed(1) : '—'}</td><td>{s.checkouts}</td><td>{s.paid}</td></tr>)}</tbody>
    </table></div>
    <h2>Pre-offer review enquiries</h2>
    <p>First 100 opt-ins, oldest first. Confirm eligibility with each buyer before counting them toward the ten interviews.</p>
    {!report.buyers?.length && <p>No enquiries yet.</p>}
    {report.buyers?.map(item => <p key={item.email}>{item.created_at.slice(0, 10)} · {item.email} · €{item.proposed_eur} proposed</p>)}
    <h2>MCP feedback</h2>
    {report.feedback.length === 0 && <p>No feedback yet.</p>}
    {report.feedback.map((item, index) => <article key={index} className="mb-4 border-b pb-4 [overflow-wrap:anywhere]">
      <small><b className="capitalize">{item.category}</b> · {new Date(item.created_at).toLocaleString('en-GB')}</small>
      <p className="whitespace-pre-wrap">{item.message}</p>
      {item.email && <small>Reply to {item.email}</small>}
    </article>)}
    <h2>Latest waitlist requests</h2>
    {report.recent.length === 0 && <p>No requests yet.</p>}
    {report.recent.map(r => <p key={r.email}><b>{r.email}</b> · {r.source} · {r.created_at.slice(0, 10)}{r.interest && <><br />{r.interest}</>}
        {r.mail && <><br /><small>Subscriber confirmation {r.mail.receipt?.status} · Owner notification {r.mail.owner?.status}</small></>}
      </p>)}
    {marker ? <a className="beta-link" href="/admin">Close report</a>
      : <button className="beta-link" onClick={() => { setMessage(''); setReport(undefined); }}>Close report</button>}
  </>;
}
