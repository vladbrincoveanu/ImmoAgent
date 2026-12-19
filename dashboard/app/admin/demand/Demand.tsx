'use client';

import { useEffect, useState } from 'react';

type Report = {
  views: number; requests: number; paid: number; capacity: number; used: number; monthlyEuro: number;
  sources: { source: string; views: number; requests: number; checkouts: number; paid: number }[];
  feedback: { created_at: string; category: string; message: string; email?: string }[];
  recent: {
    email: string; interest: string; source: string; created_at: string;
    mail?: { receipt?: { status: string }; owner?: { status: string } };
  }[];
};

async function loadReport(headers: HeadersInit, signal?: AbortSignal): Promise<Report> {
  const res = await fetch('/api/admin/demand', { cache: 'no-store', headers, signal });
  if (!res.ok) throw new Error();
  return res.json();
}

export function Demand({ marker }: { marker: string | null }) {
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
    <p>{report.views} offer views · {report.requests} unique waitlist emails · {report.paid} of {report.capacity} spots paid · {report.used} paying members have connected</p>
    <p>Signups per 100 views count unique waitlist emails against all offer views, including repeat visits. Checkout starts include abandoned sessions. Paid spots count current subscribers only.</p>
    <div className="report-table"><table>
      <thead><tr>{['Source', 'Views', 'Waitlist', 'Signups / 100 views', 'Checkout starts', 'Paid spots'].map(h => <th key={h}>{h}</th>)}</tr></thead>
      <tbody>{report.sources.map(s => <tr key={s.source}><td>{s.source}</td><td>{s.views}</td><td>{s.requests}</td>
        <td>{s.views ? (100 * s.requests / s.views).toFixed(1) : '—'}</td><td>{s.checkouts}</td><td>{s.paid}</td></tr>)}</tbody>
    </table></div>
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
