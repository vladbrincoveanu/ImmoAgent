import { useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { channels, landingPages, listingLabels, listingPath } from '@/lib/search-entry';
import { consoleSources, initialSelection, landingAudience, language, periods, readSelection } from '@/lib/search-report';
import { GoogleQueries } from './GoogleQueries';
import type { conversionReport } from '@/lib/search-conversions';

type Day = Awaited<ReturnType<typeof conversionReport>>[number];
const labels = {
  google: 'Google', bing: 'Bing', search: 'Other search engines', assistant: 'AI assistants',
  campaign: 'Campaigns', referral: 'Other referrals', unknown: 'Direct or unknown',
};
const empty = () => ({ visits: 0, provider: 0, waitlist: 0, checkout: 0, paid: 0 });
const select = 'rounded-lg border border-[var(--rule)] bg-[var(--p-card)] px-3 py-2 text-base';

function Counts({ counts }: { counts: ReturnType<typeof empty> }) {
  const rate = (n: number) => <span className="block text-sm text-[var(--p-muted)]">{(100 * n / counts.visits).toFixed(1)}%</span>;
  return <><td>{counts.visits}</td><td>{counts.provider}{rate(counts.provider)}</td>
    <td>{counts.waitlist}</td><td>{counts.checkout}</td><td>{counts.paid}{rate(counts.paid)}</td></>;
}

export function SearchConversions({ days, marker }: { days: Day[]; marker: string | null }) {
  const params = useSearchParams();
  const callback = params.get('console');
  const [selection, setSelection] = useState(() => readSelection(params) ?? initialSelection);
  const { period, lang, page, source } = selection;
  const { from, to } = periods[Number(period)];
  const showGoogle = consoleSources.includes(source);
  const filters = new URLSearchParams({ period, lang, page }).toString();
  const pages = [...landingPages, listingPath].filter(path => lang === 'all' || language(path) === lang);
  const rows = new Map<string, ReturnType<typeof empty>>();
  const placements = new Map<string, { tag: string; audience: string; visits: number; clicks: number }>();
  const total = empty();
  for (const day of days) {
    if (day.daysAgo < from || day.daysAgo > to || (lang !== 'all' && language(day.path) !== lang)) continue;
    if (page && (page === listingPath ? !listingLabels.has(day.path) : day.path !== page)) continue;
    if (source === 'organic' ? !['google', 'bing', 'search'].includes(day.channel)
      : source !== 'all' && source !== day.channel) continue;
    const row = rows.get(day.path) ?? empty();
    for (const key of ['visits', 'provider', 'waitlist', 'checkout', 'paid'] as const) {
      row[key] += day[key];
      total[key] += day[key];
    }
    rows.set(day.path, row);
    if (source === 'campaign' && day.placement) {
      const audience = landingAudience(day.path);
      const key = day.placement + '/' + audience;
      const item = placements.get(key) ?? { tag: day.placement, audience, visits: 0, clicks: 0 };
      item.visits += day.visits;
      item.clicks += day.provider;
      placements.set(key, item);
    }
  }
  const sorted = [...rows].sort(([, a], [, b]) => b.paid - a.paid || b.provider - a.provider || b.visits - a.visits);
  return <section aria-label="Search conversions" className="mb-10">
    <h2>Search conversions</h2>
    <p className="text-base">Which landing pages led visitors to an original ad or a first Pro payment? Rates use all visits in the row.</p>
    <div className="flex flex-wrap gap-2 mb-4">
      <select className={select} aria-label="Traffic source" value={source} onChange={e => setSelection({ ...selection, source: e.target.value })}>
        <option value="organic">Organic search</option>
        {channels.map(c => <option key={c} value={c}>{labels[c]}</option>)}
        <option value="all">All sources</option>
      </select>
      <select className={select} aria-label="Landing language" value={lang} onChange={e => setSelection({ ...selection, lang: e.target.value, page: '' })}>
        <option value="all">Both languages</option><option value="DE">German</option><option value="EN">English</option>
      </select>
      <select className={select} aria-label="Visit period" value={period} onChange={e => setSelection({ ...selection, period: e.target.value })}>
        {periods.map(({ title }, i) => <option key={title} value={i}>{title}</option>)}
      </select>
      <select className={select + ' min-w-0 max-w-full'} aria-label="Landing page" value={page}
        onChange={e => setSelection({ ...selection, page: e.target.value })}>
        <option value="">All landing pages</option>
        {pages.map(path => <option key={path} value={path}>{path === listingPath ? 'All listing details' : path}</option>)}
      </select>
    </div>
    {source === 'campaign' && <div className="mb-6">
      <h3>Campaign links</h3>
      <p className="text-base">Audience describes the first page. We count visits with at least one provider click, even if a visitor clicks several ads. Earlier totals without a link tag appear only in the page report.</p>
      {placements.size ? <div className="report-table"><table aria-label="Campaign links" className="text-sm sm:text-base tabular-nums">
        <thead><tr><th>Link tag</th><th>Audience</th><th>Visits</th><th>With a click</th><th>Click rate</th></tr></thead>
        <tbody>{[...placements.entries()].sort(([, a], [, b]) => b.clicks - a.clicks || b.visits - a.visits)
          .map(([key, item]) => <tr key={key}>
            <th scope="row" className="font-medium">{item.tag}</th><td>{item.audience}</td>
            <td>{item.visits}</td><td>{item.clicks}</td><td>{item.visits ? (100 * item.clicks / item.visits).toFixed(1) + '%' : '—'}</td>
          </tr>)}</tbody>
      </table></div> : <p className="text-base">Give each link a distinct tag, such as <code>?utm_source=x_kauf_01</code>.</p>}
    </div>}
    {!sorted.length ? <p role="status">No visits recorded for this selection yet.</p> :
      <div className="report-table mb-4"><table aria-label="Conversions by landing page" className="text-sm sm:text-base tabular-nums">
        <thead className="whitespace-nowrap"><tr><th>Landing page</th><th>Visits</th><th>Ad clicks</th><th>Waitlist</th><th>Checkout</th><th>Paid</th></tr></thead>
        <tbody>
          {(!page || sorted.length > 1) && <tr className="font-semibold"><th scope="row">All selected pages</th><Counts counts={total} /></tr>}
          {sorted.map(([path, counts]) => <tr key={path}>
            <th scope="row" className="font-normal"><b>{language(path)}</b> {listingLabels.get(path) ?? path}
              {!page && showGoogle && marker && <button className="beta-link text-sm block text-left"
                onClick={() => {
                  setSelection({ ...selection, source: 'google', page: listingLabels.has(path) ? listingPath : path });
                  requestAnimationFrame(() => document.getElementById('google-queries')?.scrollIntoView({ block: 'nearest' }));
                }}>{listingLabels.has(path) ? 'Queries for all listings' : 'View Google queries'}</button>}
            </th>
            <Counts counts={counts} />
          </tr>)}
        </tbody>
      </table></div>}
    <details className="text-base">
      <summary className="cursor-pointer underline underline-offset-4">How to read search conversions</summary>
      <p className="mt-3">We count each action once per estimated visit, even across language changes. A visit ends after 30 minutes of inactivity or at Vienna midnight. Shared networks and browser versions can merge visits. Missing referrers stay unknown.</p>
      <p>Ad clicks include provider links. Waitlist counts new signups. Checkout counts newly opened sessions. Paid counts first payments verified within 24 hours of checkout, credited to the visit date. Renewals and cancellations do not change it.</p>
      <p>Select Google to compare visits with <a className="beta-link" href="https://search.google.com/search-console">Search Console</a>. Language describes the landing page. Google counts clicks in Pacific time and we count visits in Vienna time. The totals can differ.</p>
    </details>
    {showGoogle && <GoogleQueries key={filters} marker={marker} filters={filters} source={source} callback={callback} />}
  </section>;
}
