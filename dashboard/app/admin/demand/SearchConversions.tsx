import { useState } from 'react';
import { channels, listingLabels } from '@/lib/search-entry';
import type { conversionReport } from '@/lib/search-conversions';

type Day = Awaited<ReturnType<typeof conversionReport>>[number];
const labels = {
  google: 'Google', bing: 'Bing', search: 'Other search engines', assistant: 'AI assistants',
  campaign: 'Campaigns', referral: 'Other referrals', unknown: 'Direct or unknown',
};
const periods = [
  { title: 'Today', from: 0, to: 0 },
  { title: 'Last 7 days', from: 0, to: 6 },
  { title: 'Last 30 days', from: 0, to: 29 },
  { title: 'Last 28 complete days', from: 1, to: 28 },
  { title: 'Previous 28 days', from: 29, to: 56 },
];
const language = (path: string) => path === '/de' || path.startsWith('/de/') ? 'DE' : 'EN';
const empty = () => ({ visits: 0, provider: 0, waitlist: 0, checkout: 0, paid: 0 });
const select = 'rounded-lg border border-[var(--rule)] bg-[var(--p-card)] px-3 py-2 text-base';

function Counts({ counts }: { counts: ReturnType<typeof empty> }) {
  const rate = (n: number) => <span className="block text-sm text-[var(--p-muted)]">{(100 * n / counts.visits).toFixed(1)}%</span>;
  return <><td>{counts.visits}</td><td>{counts.provider}{rate(counts.provider)}</td>
    <td>{counts.waitlist}</td><td>{counts.checkout}</td><td>{counts.paid}{rate(counts.paid)}</td></>;
}

export function SearchConversions({ days }: { days: Day[] }) {
  const [period, setPeriod] = useState(1);
  const [source, setSource] = useState('organic');
  const [lang, setLang] = useState('all');
  const { from, to } = periods[period];
  const rows = new Map<string, ReturnType<typeof empty>>();
  const total = empty();
  for (const day of days) {
    if (day.daysAgo < from || day.daysAgo > to || (lang !== 'all' && language(day.path) !== lang)) continue;
    if (source === 'organic' ? !['google', 'bing', 'search'].includes(day.channel)
      : source !== 'all' && source !== day.channel) continue;
    const row = rows.get(day.path) ?? empty();
    for (const key of ['visits', 'provider', 'waitlist', 'checkout', 'paid'] as const) {
      row[key] += day[key];
      total[key] += day[key];
    }
    rows.set(day.path, row);
  }
  const sorted = [...rows].sort(([, a], [, b]) => b.paid - a.paid || b.provider - a.provider || b.visits - a.visits);
  return <section aria-label="Search conversions" className="mb-10">
    <h2>Search conversions</h2>
    <p className="text-base">Which landing pages led visitors to an original ad or a first Pro payment? Rates use all visits in the row.</p>
    <div className="flex flex-wrap gap-2 mb-4">
      <select className={select} aria-label="Traffic source" value={source} onChange={e => setSource(e.target.value)}>
        <option value="organic">Organic search</option>
        {channels.map(c => <option key={c} value={c}>{labels[c]}</option>)}
        <option value="all">All sources</option>
      </select>
      <select className={select} aria-label="Landing language" value={lang} onChange={e => setLang(e.target.value)}>
        <option value="all">Both languages</option><option value="DE">German</option><option value="EN">English</option>
      </select>
      <select className={select} aria-label="Visit period" value={period} onChange={e => setPeriod(Number(e.target.value))}>
        {periods.map(({ title }, i) => <option key={title} value={i}>{title}</option>)}
      </select>
    </div>
    {!sorted.length ? <p role="status">No visits recorded for this selection yet.</p> :
      <div className="report-table mb-4"><table aria-label="Conversions by landing page" className="text-sm sm:text-base tabular-nums">
        <thead className="whitespace-nowrap"><tr><th>Landing page</th><th>Visits</th><th>Ad clicks</th><th>Waitlist</th><th>Checkout</th><th>Paid</th></tr></thead>
        <tbody>
          <tr className="font-semibold"><th scope="row">All selected pages</th><Counts counts={total} /></tr>
          {sorted.map(([path, counts]) => <tr key={path}>
            <th scope="row" className="font-normal"><b>{language(path)}</b> {listingLabels.get(path) ?? path}</th>
            <Counts counts={counts} />
          </tr>)}
        </tbody>
      </table></div>}
    <details className="text-base">
      <summary className="cursor-pointer underline underline-offset-4">How to read search conversions</summary>
      <p className="mt-3">We count each action once per estimated visit, even across language changes. A visit ends after 30 minutes of inactivity or at Vienna midnight. Shared networks and browser versions can merge visits. Missing referrers stay unknown.</p>
      <p>Ad clicks include provider links. Waitlist counts new signups. Checkout counts newly opened sessions. Paid counts first payments verified within 24 hours of checkout, credited to the visit date. Renewals and cancellations do not change it.</p>
      <p>To see the queries that brought people to a page, filter by page and date in <a className="beta-link" href="https://search.google.com/search-console">Search Console</a>. Individual keywords cannot be tied to a purchase.</p>
    </details>
  </section>;
}
