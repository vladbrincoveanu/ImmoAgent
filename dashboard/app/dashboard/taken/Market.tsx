'use client';

import { proName } from '@/lib/site';
import { useEffect, useRef, useState } from 'react';
import { DistrictSelect } from '@/components/DistrictSelect';
import { validateDistrict } from '@/lib/validators';
import { SOURCE_LABELS } from '@/lib/utils';
import { SignOut } from '@/components/AlertAccess';
import { buyingSignals, type DistrictPrices, fullMarketMonths, type Group, type Grouping, type MarketReport, type Month, type Withdrawal } from '@/lib/market-history';
import { DistrictMap, districtName } from './DistrictMap';
import s from './market.module.css';

const number = new Intl.NumberFormat('en-GB', { maximumFractionDigits: 1 });
const date = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Vienna', day: 'numeric', month: 'short', year: 'numeric' });
const clock = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Vienna', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
const euro = (n: number | null) => n == null ? '—' : '€' + number.format(Math.round(n));
const monthName = (key: string, short = false) => new Date(key + '-01T12:00Z').toLocaleString('en-GB',
  { month: short ? 'short' : 'long', year: short ? undefined : 'numeric', timeZone: 'Europe/Vienna' });
const day = (key: string, year = false) => (year ? date : new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Vienna', day: 'numeric', month: 'short' }))
  .format(new Date(key + 'T12:00Z'));
const share = (part: number, whole: number) => number.format(part / whole * 100) + '%';
const days = (n: number | null) => n == null ? '—' : n < 1 ? '<1 day' : n === 1 ? '1 day' : number.format(n) + ' days';
const portal = (id: string) => Object.hasOwn(SOURCE_LABELS, id) ? SOURCE_LABELS[id] : id;
const measures = {
  days: 'Time online', soldDays: 'Time to sold', ask: 'Opening €/m²', added: 'New ads', offline: 'Went offline', reducedPct: 'Price cuts',
};
type Metric = keyof typeof measures;
const comparisons: Record<'district' | Grouping, { name: string; labels?: Record<string, string> }> = {
  district: { name: 'District' },
  rooms: { name: 'Rooms', labels: { 1: '1 room', 2: '2 rooms', 3: '3 rooms', 4: '4 rooms', 5: '5 or more rooms' } },
  size: { name: 'Floor area', labels: { small: 'Under 50 m²', medium: '50 to <80 m²', large: '80 m² or more' } },
  budget: { name: 'Budget', labels: { 200: 'Under €200,000', 300: '€200,000 to <€300,000', 400: '€300,000 to <€400,000',
    500: '€400,000 to <€500,000', 750: '€500,000 to <€750,000', 1000: '€750,000 to <€1,000,000', more: '€1,000,000 or more' } },
  condition: { name: 'Condition', labels: { new: 'First occupancy', renovate: 'Needs renovation' } },
  portal: { name: 'Portal' },
};
type Comparison = keyof typeof comparisons;

const mapCredit = <a href="https://www.data.gv.at/katalog/datasets/1d5c2411-9719-4c8f-b99d-57a5f4a4ae41">District boundaries · Stadt Wien · CC BY 4.0</a>;

function GuestMap({ district, prices, choose }: { district: string; prices?: DistrictPrices; choose: (district: string) => void }) {
  const map = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const root = map.current;
    if (!root) return;
    const moduleUrl = '/moments/moments.js';
    const mounted = import(/* webpackIgnore: true */ moduleUrl).then(async effects => {
      await effects.mountAll(root);
      return effects;
    }).catch(() => null);
    // Leaving the page can remove the guest map before the module finishes loading.
    return () => { void mounted.then(effects => effects?.unmountAll(root)); };
  }, []);
  return <div className={s.guestMap} ref={map}>
    <div data-moment="cursor-spotlight" data-moment-opts='{"rest":[0.44,0.54],"radius":280}'>
      <DistrictMap district={district} data={prices} choose={prices && choose} />
    </div>
    <div className={s.credit}>{mapCredit}</div>
  </div>;
}

function observations(m: Month, key: Metric) {
  return m[({ days: 'timed', soldDays: 'soldTimed', ask: 'priced', reducedPct: 'paired',
    added: 'added', offline: 'offline' } as const)[key]];
}

function value(m: Month, key: Metric) {
  const n = observations(m, key) >= 30 ? m[key] : null;
  if (n == null) return '—';
  if (key === 'ask') return euro(n);
  if (key === 'days' || key === 'soldDays') return days(n);
  return number.format(n) + (key === 'reducedPct' ? '%' : '');
}

function difference(now: number | null, before: number | null, unit: string) {
  if (now == null || before == null) return '—';
  const diff = Math.round((now - before) * 10) / 10;
  return (diff > 0 ? '+' : '') + number.format(diff) + unit;
}

// What the record cannot show for a month, in the reader's terms.
function coverage(report: MarketReport, from: string) {
  const pauses = report.gaps.filter(g => g.to >= from).map(g => `No scans ran from ${day(g.from)} to ${day(g.to, true)}.`);
  if (report.widened) pauses.push(`Tracking last widened on ${day(report.widened, true)}. Earlier counts and times cover fewer ads.`);
  return pauses.join(' ');
}

function Trend({ report, index, select, metric, setMetric, sold }: {
  report: MarketReport; index: number; select: (i: number) => void; metric: Metric; setMetric: (key: Metric) => void; sold: boolean;
}) {
  const months = report.months.slice(12);
  const selected = report.months[index];
  const prev = report.months[index - 1];
  const year = report.months[index - 12];
  const max = Math.max(...months.map(m => observations(m, metric) >= 30 ? m[metric] ?? 0 : 0));
  const baseline = metric === 'reducedPct' ? 100 : Math.max(1, Math.ceil(max));
  const sample = observations(selected, metric);
  const late = metric === 'added' ? selected.backlogIn : metric === 'offline' ? selected.backlogOut : 0;
  const note = coverage(report, months[0].month);
  return <div className={s.trend}>
    <div className={s.chartHead}>
      <h2>Monthly trends</h2>
      <label><span className="sr-only">Chart measure</span>
        <select value={metric} onChange={event => setMetric(event.target.value as Metric)}>
          {Object.entries(measures).filter(([key]) => sold || key !== 'soldDays').map(([key, text]) => <option key={key} value={key}>{text}</option>)}
        </select>
      </label>
    </div>
    <div className={s.readout} aria-live="polite">
      <strong>{value(selected, metric)}</strong>
      <div>
        <select aria-label="Review month" value={index} onChange={event => select(Number(event.target.value))}>
          {months.map((m, i) => <option value={12 + i} key={m.month}>{monthName(m.month)}{m.month === report.current ? ' so far' : ''}</option>)}
        </select>
        <span>{sample < 30 ? 'Fewer than 30 ads. No trend shown.' : number.format(sample) + ' ads'}</span>
        {late > 0 && <span>{number.format(late)} more recorded during catch-up</span>}
      </div>
    </div>
    <div className={s.hatch}>Month in progress or incomplete tracking</div>
    <div className={s.plot} role="group" aria-label="Select a month">
      {[1, .5, 0].map(tick => <div key={tick} className={s.line} style={{ bottom: 100 * tick + '%' }}>
        {number.format(baseline * tick)}{metric === 'reducedPct' ? '%' : ''}
      </div>)}
      {months.map((m, i) => <button key={m.month} aria-pressed={i + 12 === index} type="button"
        data-partial={m.partial || m.month === report.current || undefined}
        aria-label={monthName(m.month) + (m.month === report.current ? ' so far, ' : m.partial ? ', incomplete tracking, ' : ', ') + value(m, metric)}
        title={monthName(m.month) + ' · ' + value(m, metric) + (m.partial ? ' · incomplete tracking' : '')}
        onClick={() => select(i + 12)}>
        {observations(m, metric) >= 30 && m[metric] != null && m[metric] > 0 && <i style={{ height: m[metric] / baseline * 100 + '%' }} />}
        <span>{monthName(m.month, true)}</span>
      </button>)}
      {!max && <p>No month has enough data for a trend.</p>}
    </div>
    <div className={s.references}>
      {selected.month === report.current ? <span>Month in progress. Select a full month to compare.</span> : <>
        <span>{monthName(prev.month, true)} {prev.month.slice(0, 4)} <b>{value(prev, metric)}</b></span>
        <span>{monthName(year.month, true)} {year.month.slice(0, 4)} <b>{value(year, metric)}</b></span>
      </>}
    </div>
    {note && <p className={s.cadence}>{note}</p>}
  </div>;
}

function MonthReview({ report, index, sold }: { report: MarketReport; index: number; sold: boolean }) {
  const month = report.months[index];
  const prior = report.months[index - 1];
  const late = month.backlogIn + month.backlogOut;
  return <section className={s.section}>
    <h2>{monthName(month.month)} {month.month === report.current ? 'so far' : 'in detail'}</h2>
    <p>Ads can disappear after a sale, an expiry or a withdrawal. Only the publisher can mark one sold.</p>
    <dl className={s.numbers}>
      {(Object.keys(measures) as Metric[]).filter(key => sold || key !== 'soldDays').map(key => <div key={key}>
        <dt>{measures[key]}</dt><dd>{value(month, key)}</dd>
        {month.month !== report.current && <dd>Prior month <b>{value(prior, key)}</b></dd>}
      </div>)}
    </dl>
    {late > 0 && <p>{number.format(month.backlogIn)} first sightings and {number.format(month.backlogOut)} removals were recorded
      while tracking caught up. Their dates show when we looked, so they are left out of the counts and the time online.</p>}
    <p>{sold && <>{number.format(month.sold)} marked sold{month.soldTimed < month.sold && ` (${month.soldTimed} with known dates)`} · </>}
      {number.format(month.relisted)} relisted · {month.paired ? `${month.reduced} of ${month.paired} ended below their opening ask` : 'No paired prices'}</p>
  </section>;
}

function Now({ report, place, district, href }: { report: MarketReport; place: string; district: string; href: string }) {
  const { stock, city } = report;
  const gap = district && stock.n >= 10 && city.median ? Math.round((stock.median! / city.median - 1) * 100) : null;
  return <div className={s.now}>
    <h2>Asking prices in {place} now</h2>
    <div className={s.readout}>
      <strong>{euro(stock.median)}</strong>
      <div><b>per m², median</b>
        <span>{stock.n >= 5 ? `Half of the ${number.format(stock.n)} active ads ask ${euro(stock.p25)} to ${euro(stock.p75)}` : 'Too few active ads for a range'}</span></div>
    </div>
    {gap != null && <p>{gap ? `${Math.abs(gap)}% ${gap > 0 ? 'above' : 'below'}` : 'Level with'} the Vienna median of {euro(city.median)} per m².</p>}
    <dl className={s.numbers}>
      <div><dt>Active ads</dt><dd>{number.format(stock.n)}</dd>
        <dd>{district && city.n ? `${share(stock.n, city.n)} of Vienna’s ${number.format(city.n)}` : 'Seen in the last 7 days'}</dd></div>
      <div><dt>Median price</dt><dd>{euro(stock.price)}</dd></div>
      <div><dt>Median size</dt><dd>{stock.area == null ? '—' : number.format(stock.area) + ' m²'}</dd></div>
      <div><dt>Price cut since first seen</dt><dd>{stock.known >= 20 ? share(stock.lower, stock.known) : '—'}</dd>
        <dd>{number.format(stock.lower)} of {number.format(stock.known)} ads with a first price{stock.cut != null && ` · typical cut ${number.format(stock.cut)}%`}</dd></div>
    </dl>
    <a className={s.link} href={href}>View listings in {place}</a>
    <p className={s.cadence}>Recent ads are scheduled for checks every 4 hours. {report.lastCheck
      ? `Last attempt here ${clock.format(report.lastCheck)} Vienna time.` : 'No checks logged here yet.'}</p>
  </div>;
}

function Compare({ report, place, district, choose }: { report: MarketReport; place: string; district: string; choose: (district: string) => void }) {
  const [chosen, setView] = useState<Comparison>('district');
  const [all, setAll] = useState(false);
  const groups = (key: Comparison): (Group & { text: string })[] => {
    if (key === 'district') return report.districts.map(d => ({ ...d.live, text: districtName(d.id) }))
      .sort((a, b) => Number(b.n >= 5) - Number(a.n >= 5) || b.median! - a.median!);
    const { labels } = comparisons[key];
    if (!labels) return report.segments[key].map(g => ({ ...g, text: portal(g.key) })).sort((a, b) => b.n - a.n);
    return Object.entries(labels).flatMap(([id, text]) => report.segments[key].filter(g => g.key === id).map(g => ({ ...g, text })));
  };
  const views = (Object.keys(comparisons) as Comparison[]).filter(key => key === 'district' || groups(key).length > 1);
  const view = views.includes(chosen) ? chosen : 'district';
  const rows = groups(view);
  const rated = rows.filter(row => row.n >= 5);
  const low = Math.min(...rated.map(row => row.p25!)), high = Math.max(...rated.map(row => row.p75!));
  const at = (rate: number) => ((rate - low) / (high - low) * 100).toFixed(1) + '%';
  const everywhere = view === 'district';
  const reference = everywhere ? report.city.median : report.stock.median;
  const stated = rows.reduce((sum, row) => sum + row.n, 0);
  return <section className={s.section}>
    <div className={s.chartHead}>
      <h2>{everywhere ? 'Asking prices by district' : `Asking prices in ${place} by ${comparisons[view].name.toLowerCase()}`}</h2>
      <label><span className="sr-only">Compare by</span>
        <select value={view} onChange={event => setView(event.target.value as Comparison)}>
          {views.map(key => <option key={key} value={key}>{comparisons[key].name}</option>)}
        </select>
      </label>
    </div>
    <p>Active ads only. The bar spans the middle half of asking prices per m² and the gap in it marks the median.
      {reference != null && high > low && ` The dashed line is the ${everywhere ? 'Vienna' : place} median of ${euro(reference)}.`}</p>
    <table className={`${s.table} ${s.compare}`} data-all={all || undefined}>
      <thead><tr><th>{comparisons[view].name}</th><th>Ads</th><th>Median price</th><th>Median size</th>
        <th>Median per m²</th><th>Middle half per m²</th><th>Price cuts</th></tr></thead>
      <tbody>{rows.map(row => {
        const few = row.n < 5;
        return <tr key={row.key}>
          <th scope="row">{everywhere ? <button type="button" className={s.link} aria-pressed={district === row.key}
            onClick={() => choose(district === row.key ? '' : row.key)}>{row.text}</button> : row.text}</th>
          <td data-label="Ads">{number.format(row.n)}</td>
          <td data-label="Median price">{few ? '—' : euro(row.price)}</td>
          <td data-label="Median size">{few ? '—' : number.format(row.area!) + ' m²'}</td>
          <td data-label="Median per m²">{few ? '—' : euro(row.median)}</td>
          <td data-label="Middle half per m²">{few ? 'Under 5 ads' : <>
            {high > low && <span className={s.range} aria-hidden="true" style={{ '--from': at(row.p25!), '--to': at(row.p75!), '--mid': at(row.median!) } as React.CSSProperties}>
              <i />{reference != null && reference >= low && reference <= high && <b style={{ left: at(reference) }} />}</span>}
            <small>{euro(row.p25)} to {euro(row.p75)}</small></>}</td>
          <td data-label="Price cuts" title={`${row.lower} of ${row.known} ads with a recorded first price`}>
            {row.known >= 20 ? share(row.lower, row.known) : '—'}</td>
        </tr>;
      })}</tbody>
    </table>
    {rows.length > 8 && <button className={`${s.link} ${s.more}`} onClick={() => setAll(!all)}>{all ? 'Show fewer' : `Show all ${rows.length}`}</button>}
    <p>Price cuts show the share of ads now asking less than when we first saw them. A dash means fewer than 20 ads have a first price.
      {view === 'condition' && report.stock.n > 0 && ` Condition is the portal’s own field. ${share(stated, report.stock.n)} of ads state one of these two.`}
      {view === 'portal' && ' One home can appear on several portals.'}</p>
  </section>;
}

function Pace({ report, place }: { report: MarketReport; place: string }) {
  const { staying, days: recent, week, stock } = report;
  const peak = Math.max(1, ...recent.map(d => Math.max(d.added, d.offline)));
  const rows = { added: ['New ads', 'backlogIn'], offline: ['Went offline', 'backlogOut'] } as const;
  const note = coverage(report, recent[0].day);
  return <section className={s.section}>
    <h2>How fast ads come and go in {place}</h2>
    <p>The share of ads gone within a number of days of first appearing. An ad still online counts for as long as we have followed it,
      so recent ads do not make the market look faster than it is.</p>
    <dl className={s.numbers}>
      {staying.gone.map(({ days: limit, pct }) => <div key={limit}>
        <dt>Within {limit} days</dt><dd>{pct == null ? '—' : pct + '%'}</dd>{pct == null && <dd>Not followed that long yet</dd>}
      </div>)}
    </dl>
    <p>Based on {number.format(staying.followed)} ads we saw appear in the last 180 days. An ad can leave after a sale, an expiry or a withdrawal.</p>
    <h3>The last 28 days</h3>
    <p>{week ? <><b>Last 7 days</b> {number.format(week.added)} new · {number.format(week.offline)} went offline
      {stock.n > 0 && ` · ${share(week.offline, stock.n)} of today’s active ads`}{week.backlog > 0 && ` · ${number.format(week.backlog)} more recorded during catch-up`}</>
      : 'Weekly totals appear after seven full days of scans with no change in tracking.'}</p>
    <div className={s.days}>
      {(Object.keys(rows) as (keyof typeof rows)[]).map(key => <div key={key} role="img"
        aria-label={`${rows[key][0]} per day from ${day(recent[0].day)} to ${day(recent.at(-1)!.day)}, at most ${Math.max(...recent.map(d => d[key]))} in a day. Daily figures follow in a table.`}>
        <span>{rows[key][0]}</span>
        <div>{recent.map(d => <span key={d.day} data-off={!d.scanned || d[rows[key][1]] > 0 || undefined}
          title={`${day(d.day)} · ${!d.scanned ? 'no scans' : number.format(d[key]) + (d[rows[key][1]] ? ` · ${number.format(d[rows[key][1]])} more during catch-up` : '')}`}>
          {d[key] > 0 && <i style={{ height: d[key] / peak * 100 + '%' }} />}</span>)}</div>
      </div>)}
      <div aria-hidden="true"><span>Up to {number.format(peak)} a day</span><div><span>{day(recent[0].day)}</span><span>{day(recent.at(-1)!.day)}</span></div></div>
    </div>
    <div className={s.hatch}>Scans paused or catching up</div>
    <p>On hatched days the record shows when we looked. A portal read for the first time, or again after a pause, shows all its ads at once.
      Those ads are left out of the bars.{note && ' ' + note}</p>
    <details className={s.method}>
      <summary>Daily figures</summary>
      <table className={s.table}>
        <thead><tr><th>Day</th><th>New</th><th>Went offline</th><th>Recorded during catch-up</th></tr></thead>
        <tbody>{[...recent].reverse().map(d => <tr key={d.day}>
          <th scope="row">{day(d.day)}</th>
          {d.scanned ? <><td data-label="New">{number.format(d.added)}</td><td data-label="Went offline">{number.format(d.offline)}</td>
            <td data-label="Recorded during catch-up">{number.format(d.backlogIn + d.backlogOut)}</td></>
            : <td colSpan={3}>No scans</td>}
        </tr>)}</tbody>
      </table>
    </details>
  </section>;
}

function Timing({ months, place, select }: { months: Month[]; place: string; select: (index: number, metric: Metric) => void }) {
  const signals = buyingSignals(fullMarketMonths(months));
  const labels = { ask: 'Lowest opening price per m²', added: 'Most new listings', days: 'Longest time online', reducedPct: 'Highest share of price cuts' };
  return <section className={s.section}>
    <h2>When buyers had more choice in {place}</h2>
    <p>Compare the last 12 full months. Each comparison needs three months with at least 30 observations each.
      New listings and time online leave out months with incomplete tracking.</p>
    <div className={s.signals}>
      {(Object.keys(labels) as Array<keyof typeof signals>).map(k => {
        const m = signals[k];
        return m ? <button type="button" key={k} onClick={() => {
          select(months.indexOf(m), k);
          document.getElementById('market-trends')?.focus();
        }}>
          <span>{labels[k]}</span><b>{monthName(m.month)}</b><strong>{value(m, k)}</strong>
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" aria-hidden="true">
            <path d="M5 19 19 5M6 5h13v13" /></svg>
        </button> : <div key={k}><span>{labels[k]}</span><span>No clear comparison yet</span></div>;
      })}
    </div>
    <p>These are past asking prices. A change in the mix of homes can move the median. Compare a similar floor area before deciding when to make an offer.</p>
  </section>;
}

function Publishers({ report, index, sold }: { report: MarketReport; index: number; sold: boolean }) {
  const [agencies, setAgencies] = useState(false);
  const [all, setAll] = useState(false);
  const selected = report.months[index].month;
  const previous = selected === report.current ? null : report.months[index - 1].month;
  const rows = (agencies ? report.agencies : report.sources)
    .filter(r => r.months[selected] || (previous && r.months[previous]))
    .sort((a, b) => (b.months[selected]?.offline ?? 0) - (a.months[selected]?.offline ?? 0) || a.label.localeCompare(b.label));
  return <section className={s.section}>
    <div className={s.chartHead}>
      <h2>{agencies ? 'Agencies' : 'Portals'} in {monthName(selected)}</h2>
      <div className={s.switch}>
        <button type="button" aria-pressed={!agencies} onClick={() => setAgencies(false)}>Portals</button>
        <button type="button" aria-pressed={agencies} onClick={() => setAgencies(true)}>Agencies</button>
      </div>
    </div>
    <p>{agencies ? 'Only ads that name a company are included. Coverage grows as new ads are collected.' :
      'One home can appear on several portals. Each ad has its own timeline.'}</p>
    {previous && <p>Time online change compares the median with {monthName(previous)}.</p>}
    {rows.length ? <>
      <table className={s.table}>
        <thead><tr><th>{agencies ? 'Agency' : 'Portal'}</th><th>New</th><th>Offline</th>{sold && <><th>Marked sold</th>
          <th>Median to sold</th></>}<th>Median online</th>{previous && <th>Time online change</th>}<th>Price cuts</th></tr></thead>
        <tbody>{rows.slice(0, all ? rows.length : 8).map(({ label, months }) => {
          const m = months[selected];
          return <tr key={label}>
            <th scope="row">{agencies ? label : portal(label)}</th>
            <td data-label="New">{m?.added ?? 0}</td><td data-label="Offline">{m?.offline ?? 0}</td>
            {sold && <><td data-label="Marked sold">{m?.sold ?? 0}</td>
            <td data-label="Median to sold">{days(m?.soldDays)}</td></>}
            <td data-label="Median online">{days(m?.days)}{m?.timed > 0 && <small> · {m.timed} timed</small>}</td>
            {previous && <td data-label="Time online change">{m?.timed >= 30 && months[previous]?.timed >= 30 ? difference(m.days, months[previous].days, ' d') : '—'}</td>}
            <td data-label="Price cuts">{m?.reducedPct != null ? m.reducedPct + '%' : '—'}</td>
          </tr>;
        })}</tbody>
      </table>
      {rows.length > 8 && <button className={s.link} onClick={() => setAll(!all)}>{all ? 'Show fewer' : `Show all ${rows.length}`}</button>}
    </> : <p>No {agencies ? 'named agencies' : 'portals'} to compare here yet. Try another month or district.</p>}
  </section>;
}

function Archive({ rows, month }: { rows: Withdrawal[]; month: string }) {
  return <section className={s.section}>
    <h2>Off the market in {monthName(month)}</h2>
    {rows.length ? <>
      <p>Up to ten recent removals. Open a listing to see its dates and asking prices.</p>
      {rows.map((row, i) => <details className={s.record} key={i}>
        <summary><span>{row.title}</span><span>{districtName(row.district)} · {portal(row.source)}</span>
          <b>{row.sold ? 'Marked sold' : 'Offline'} · {date.format(row.end)}</b></summary>
        <dl>{[
          ['First seen', row.first && date.format(row.first)], ['This listing began', row.start && date.format(row.start)],
          ['Opening ask', euro(row.opening)], ['Last ask', euro(row.last)], ['Relisted', row.returned && date.format(row.returned)],
        ].map(([label, amount]) => <div key={label}><dt>{label}</dt><dd>{amount ?? '—'}</dd></div>)}</dl>
      </details>)}
    </> : <p>No recorded removals for this selection.</p>}
  </section>;
}

function Method({ report }: { report: MarketReport }) {
  return <details className={s.method}>
    <summary>How we check availability and calculate the figures</summary>
    <p>Checks are scheduled every four hours for recent ads and daily for older ones. Portals can block or delay checks.</p>
    <p>Of {number.format(report.active)} active ads, {number.format(report.checked)} returned a reachable page or active status in the last 24 hours. An active ad needs a price observation within seven days. Reservations and known removals are excluded.</p>
    <p>Current asking prices use active ads only. The middle half runs from the 25th to the 75th percentile. A group with fewer than five ads shows no price. One home advertised on two portals counts twice.</p>
    <p>Months follow Vienna time. Each new ad counts once. Time online is the median from first discovery or relisting until we detect removal. Ads still online and intervals without reliable dates are excluded from that median.{report.months.some(m => m.sold) && ' Time to sold uses only intervals where the publisher marked the ad sold.'} Relisting starts a new interval.</p>
    <p>The share gone within a number of days follows every ad we saw appear in the last 180 days, including those still online. Each period needs at least 20 ads that could have been followed that long.</p>
    <p>Some dates say when we looked and not when the market moved. When no scan ran for three or more days, the first scan afterwards records every change at once. When one portal gains or loses in a day more than 5% of the ads we followed there over the last 90 days, we are reading it for the first time or clearing a backlog. Ads recorded on those days and the days next to them are left out of new ads, removals and times online. Months with a pause, and months before tracking last widened, are hatched because their counts cover fewer ads.</p>
    <p>Opening prices use the median initial ask per m² for new ads. Price cuts show the share of ended intervals with a lower final ask among those with both prices. A dash means no usable observations.</p>
    <p>Every price here is an asking price. The final sale price can differ. For recorded purchases, see <a href="https://www.statistik.at/statistiken/volkswirtschaft-und-oeffentliche-finanzen/preise-und-preisindizes/immobilien-durchschnittspreise">Statistics Austria’s district prices</a>. Its tables don’t state how many sales are behind each figure, so we don’t compare them with these ads.</p>
  </details>;
}

export function Market({ locked, initialDistrict, prices }: { locked: boolean; initialDistrict: string; prices?: DistrictPrices }) {
  const [access, setAccess] = useState(!locked);
  const [selectedDistrict, setDistrict] = useState(initialDistrict);
  const district = validateDistrict(selectedDistrict) ?? '';
  const [size, setSize] = useState('all');
  const [index, select] = useState(23);
  const [metric, setMetric] = useState<Metric>('days');
  const [attempt, retry] = useState(0);
  const [report, setReport] = useState<MarketReport>();
  const [error, setError] = useState('');

  useEffect(() => {
    if (!access) return;
    const controller = new AbortController();
    const params = new URLSearchParams({ size });
    if (district) params.set('district', district);
    setError('');
    setReport(undefined);
    const timeout = setTimeout(() => {
      controller.abort();
      setError('Market history took too long to load.');
    }, 20_000);
    fetch('/api/stats/market?' + params, { signal: controller.signal, cache: 'no-store' }).then(async res => {
      if (res.status === 402) { if (!controller.signal.aborted) setAccess(false); return; }
      if (res.status === 429) {
        if (!controller.signal.aborted) setError('MCP request limit reached. Try again next minute.');
        return;
      }
      if (!res.ok) throw new Error();
      const data = await res.json();
      if (!controller.signal.aborted) {
        setReport(data);
        if (!fullMarketMonths(data.months).some(m => m.added || m.offline || m.relisted)) select(24);
      }
    }).catch(() => {
      if (!controller.signal.aborted) setError('Market history couldn’t load.');
    }).finally(() => clearTimeout(timeout));
    return () => { clearTimeout(timeout); controller.abort(); };
  }, [access, size, district, attempt]);

  const place = districtName(district);
  const listingsHref = district ? `/dashboard?district=${encodeURIComponent(district)}` : '/dashboard';
  const sold = !!report?.months.some(m => m.sold);
  return <main className={s.page} id="top" tabIndex={-1}>
    {!access ? <section className={s.entry} data-enter="">
      <div className="wrap">
        <div className={`hero-text ${s.locked}`}>
          <div className="beta">
            <h1>Vienna property market<span>.</span></h1>
            <p>{prices ? <>Current median asking prices are free. See price cuts, time online and monthly trends with {proName}.</>
              : <>Compare asking prices, price cuts and time online across Vienna’s 23 districts with {proName}.</>}</p>
            <div className={s.proLinks}>
              <a className="beta-link" href="/mcp#access">Get {proName}</a>
              <a className="beta-link" href={'/mcp/account' + (district && '?district=' + district) + '#market'}>Already have Pro? Sign in</a>
            </div>
          </div>
          <GuestMap district={district} prices={prices} choose={setDistrict} />
        </div>
      </div>
    </section> : <div className="wrap">
        <header className={s.heading}>
          <div><h1>Vienna property market <span>Pro</span></h1>
            <p>{report ? `${number.format(report.tracked)} purchase ads tracked in ${place}` : 'Apartments for sale'} · <SignOut /></p>
            {report && <p className={s.cadence}>Report as of {clock.format(report.asOf)} Vienna time</p>}
          </div>
          <div className={s.filters}>
            <label>District<DistrictSelect value={district} onChange={e => setDistrict(e.target.value)} /></label>
            <label>Floor area<select value={size} onChange={e => setSize(e.target.value)}>
              <option value="all">All sizes</option><option value="small">Under 50 m²</option>
              <option value="medium">50 to &lt;80 m²</option><option value="large">80 m² or more</option>
            </select></label>
          </div>
        </header>
        {error ? <div role="alert" className={s.empty}>{error}
          <button className={s.link} onClick={() => retry(attempt + 1)}>Try again</button></div>
          : !report ? <div role="status" className={s.loading}>Loading market history…</div>
          : !report.tracked ? <div className={s.empty}><h2>No purchase ads for this selection</h2>
            <button className={s.link} onClick={() => { setSize('all'); setDistrict(''); retry(attempt + 1); }}>Check all Vienna listings</button></div>
          : <>
            <div className={s.overview} data-enter="">
              <Now report={report} place={place} district={district} href={listingsHref} />
              <DistrictMap data={report.districts} district={district} choose={setDistrict} />
            </div>
            <Compare report={report} place={place} district={district} choose={setDistrict} />
            <Pace report={report} place={place} />
            <section className={s.section} id="market-trends" tabIndex={-1}>
              <Trend report={report} index={index} select={select} metric={metric} setMetric={setMetric} sold={sold} />
            </section>
            <MonthReview report={report} index={index} sold={sold} />
            <Timing months={report.months} place={place} select={(i, key) => { select(i); setMetric(key); }} />
            <Publishers report={report} index={index} sold={sold} />
            <Archive key={index} rows={report.recent[report.months[index].month] ?? []} month={report.months[index].month} />
            <Method report={report} />
          </>}
      </div>}
      {!access && prices && <section className={`wrap ${s.prices}`} aria-labelledby="district-prices">
        <h2 id="district-prices">Median asking price per m² by district</h2>
        <ul>
          {prices.toSorted((a, b) => a.id.localeCompare(b.id)).map(({ id, live }) => <li key={id}>
            <a href={'/dashboard?district=' + id}>{districtName(id)}</a>
            <span>{live.n >= 5 ? euro(live.median!) : 'Under 5 ads'}</span>
          </li>)}
        </ul>
      </section>}
      {access && <footer className={`wrap ${s.credit}`}>{mapCredit}</footer>}
  </main>;
}
