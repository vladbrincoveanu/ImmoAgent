'use client';

import { proName } from '@/lib/site';
import { useEffect, useRef, useState } from 'react';
import { DistrictSelect } from '@/components/DistrictSelect';
import { validateDistrict } from '@/lib/validators';
import { SOURCE_LABELS } from '@/lib/utils';
import { MemberSignIn, SignOut } from '@/components/AlertAccess';
import { buyingSignals, fullMarketMonths, type MarketReport, type Month, type Withdrawal } from '@/lib/market-history';
import { DistrictMap, districtName } from './DistrictMap';
import s from './market.module.css';

const number = new Intl.NumberFormat('en-GB', { maximumFractionDigits: 1 });
const date = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Vienna', day: 'numeric', month: 'short', year: 'numeric' });
const clock = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Vienna', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
const euro = (n: number | null) => n == null ? '—' : '€' + number.format(Math.round(n));
const monthName = (key: string, short = false) => new Date(key + '-01T12:00Z').toLocaleString('en-GB',
  { month: short ? 'short' : 'long', year: short ? undefined : 'numeric', timeZone: 'Europe/Vienna' });
const days = (n: number | null) => n == null ? '—' : n < 1 ? '<1 day' : n === 1 ? '1 day' : number.format(n) + ' days';
const portal = (id: string) => Object.hasOwn(SOURCE_LABELS, id) ? SOURCE_LABELS[id] : id;
const measures = {
  days: 'Time online', soldDays: 'Time to sold', ask: 'Opening €/m²', added: 'New ads', offline: 'Went offline', reducedPct: 'Price cuts',
};
type Metric = keyof typeof measures;

const mapCredit = <a href="https://www.data.gv.at/katalog/datasets/1d5c2411-9719-4c8f-b99d-57a5f4a4ae41">District boundaries · Stadt Wien · CC BY 4.0</a>;

function GuestMap({ district }: { district: string }) {
  const map = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const root = map.current;
    if (!root) return;
    const moduleUrl = '/moments/moments.js';
    const mounted = import(/* webpackIgnore: true */ moduleUrl).then(async effects => {
      await effects.mountAll(root);
      return effects;
    }).catch(() => null);
    // Sign-in can remove the guest map before the module finishes loading.
    return () => { void mounted.then(effects => effects?.unmountAll(root)); };
  }, []);
  return <div className={s.guestMap} ref={map}>
    <div data-moment="cursor-spotlight" data-moment-opts='{"rest":[0.44,0.54],"radius":280}'>
      <DistrictMap district={district} />
    </div>
    <div className={s.credit}>{mapCredit}</div>
  </div>;
}

function value(m: Month, key: Metric) {
  const n = m[key];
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

function Trend({ report, index, select, metric, setMetric }: {
  report: MarketReport; index: number; select: (i: number) => void; metric: Metric; setMetric: (key: Metric) => void;
}) {
  const months = report.months.slice(12);
  const selected = report.months[index];
  const prev = report.months[index - 1];
  const year = report.months[index - 12];
  const max = Math.max(...months.map(m => m[metric] ?? 0));
  const baseline = metric === 'reducedPct' ? 100 : Math.max(1, Math.ceil(max));
  const sample = metric === 'days' ? selected.timed : metric === 'soldDays' ? selected.soldTimed : metric === 'ask' ? selected.priced : metric === 'reducedPct' ? selected.paired : null;
  return <div className={s.trend}>
    <div className={s.chartHead}>
      <h2>Monthly trends</h2>
      <label><span className="sr-only">Chart measure</span>
        <select value={metric} onChange={event => setMetric(event.target.value as Metric)}>
          {Object.entries(measures).map(([key, text]) => <option key={key} value={key}>{text}</option>)}
        </select>
      </label>
    </div>
    <div className={s.readout} aria-live="polite">
      <strong>{value(selected, metric)}</strong>
      <div>
        <select aria-label="Review month" value={index} onChange={event => select(Number(event.target.value))}>
          {months.map((m, i) => <option value={12 + i} key={m.month}>{monthName(m.month)}{m.month === report.current ? ' so far' : ''}</option>)}
        </select>
        {sample != null && <span>{sample ? `${metric === 'reducedPct' ? 'Share of' : 'Median of'} ${sample} ${sample === 1 ? 'ad' : 'ads'}${sample < 5 ? ' · Small sample' : ''}` : 'No observations'}</span>}
      </div>
    </div>
    <div className={s.hatch}>{monthName(report.current, true)} so far</div>
    <div className={s.plot} role="group" aria-label="Select a month">
      {[1, .5, 0].map(tick => <div key={tick} className={s.line} style={{ bottom: 100 * tick + '%' }}>
        {number.format(baseline * tick)}{metric === 'reducedPct' ? '%' : ''}
      </div>)}
      {months.map((m, i) => <button key={m.month} aria-pressed={i + 12 === index} type="button"
        aria-label={monthName(m.month) + (m.month === report.current ? ' so far, ' : ', ') + value(m, metric)} title={monthName(m.month) + ' · ' + value(m, metric)}
        onClick={() => select(i + 12)}>
        {m[metric] != null && m[metric] > 0 && <i style={{ height: m[metric] / baseline * 100 + '%' }} />}
        <span>{monthName(m.month, true)}</span>
      </button>)}
      {!max && <p>{months.every(m => m[metric] == null) ? 'No data for this measure yet.' : 'No activity in these months.'}</p>}
    </div>
    <div className={s.references}>
      {selected.month === report.current ? <span>Month in progress. Select a full month to compare.</span> : <>
        <span>{monthName(prev.month, true)} {prev.month.slice(0, 4)} <b>{value(prev, metric)}</b></span>
        <span>{monthName(year.month, true)} {year.month.slice(0, 4)} <b>{value(year, metric)}</b></span>
      </>}
    </div>
  </div>;
}

function MonthReview({ report, index }: { report: MarketReport; index: number }) {
  const month = report.months[index];
  const prior = report.months[index - 1];
  return <section className={s.section}>
    <h2>{monthName(month.month)} {month.month === report.current ? 'so far' : 'in detail'}</h2>
    <p>Ads can disappear after a sale, an expiry or a withdrawal. Only the publisher can mark one sold.</p>
    <dl className={s.numbers}>
      {(Object.keys(measures) as Metric[]).map(key => <div key={key}>
        <dt>{measures[key]}</dt><dd>{value(month, key)}</dd>
        {month.month !== report.current && <dd>Prior month <b>{value(prior, key)}</b></dd>}
      </div>)}
    </dl>
    <p>{number.format(month.sold)} marked sold{month.soldTimed < month.sold && ` (${month.soldTimed} with known dates)`} · {' '}
      {number.format(month.relisted)} relisted · {month.paired ? `${month.reduced} of ${month.paired} ended below their opening ask` : 'No paired prices'}</p>
  </section>;
}

function Timing({ months, place, select }: { months: Month[]; place: string; select: (index: number, metric: Metric) => void }) {
  const signals = buyingSignals(fullMarketMonths(months));
  const labels = { ask: 'Lowest opening price per m²', added: 'Most new listings', days: 'Longest time online', reducedPct: 'Highest share of price cuts' };
  return <section className={s.section}>
    <h2>When buyers had more choice in {place}</h2>
    <p>Compare the last 12 full months. Each comparison needs three months with at least five observations each.</p>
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

function Publishers({ report, index }: { report: MarketReport; index: number }) {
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
        <thead><tr><th>{agencies ? 'Agency' : 'Portal'}</th><th>New</th><th>Offline</th><th>Marked sold</th>
          <th>Median to sold</th><th>Median online</th>{previous && <th>Time online change</th>}<th>Price cuts</th></tr></thead>
        <tbody>{rows.slice(0, all ? rows.length : 8).map(({ label, months }) => {
          const m = months[selected];
          return <tr key={label}>
            <th scope="row">{agencies ? label : portal(label)}</th>
            <td data-label="New">{m?.added ?? 0}</td><td data-label="Offline">{m?.offline ?? 0}</td>
            <td data-label="Marked sold">{m?.sold ?? 0}</td>
            <td data-label="Median to sold">{days(m?.soldDays)}</td>
            <td data-label="Median online">{days(m?.days)}{m?.timed > 0 && <small> · {m.timed} timed</small>}</td>
            {previous && <td data-label="Time online change">{difference(m?.days, months[previous]?.days, ' d')}</td>}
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
    <p>Months follow Vienna time. Each new ad counts once. Time online is the median from first discovery or relisting until we detect removal. Ads still online and intervals without reliable dates are excluded from that median. Time to sold uses only intervals where the publisher marked the ad sold. Relisting starts a new interval.</p>
    <p>Opening prices use the median initial ask per m² for new ads. Price cuts show the share of ended intervals with a lower final ask among those with both prices. A dash means no usable observations. Gaps in historic coverage can affect comparisons.</p>
    <p>For recorded purchases, see <a href="https://www.statistik.at/statistiken/volkswirtschaft-und-oeffentliche-finanzen/preise-und-preisindizes/immobilien-durchschnittspreise">Statistics Austria’s district prices</a>.</p>
  </details>;
}

export function Market({ locked, initialDistrict }: { locked: boolean; initialDistrict: string }) {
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
    }).catch(() => { if (!controller.signal.aborted) setError('Market history couldn’t load.'); });
    return () => controller.abort();
  }, [access, size, district, attempt]);

  const place = districtName(district);
  const listingsHref = district ? `/dashboard?district=${encodeURIComponent(district)}` : '/dashboard';
  const current = report?.months.at(-1);
  return <main className={s.page} id="top" tabIndex={-1}>
    {!access ? <section className={s.entry} data-enter="">
      <div className="wrap">
        <div className={`hero-text ${s.locked}`}>
          <div className="beta">
            <h1>Vienna property market<span>.</span></h1>
            <p>Compare asking prices, price cuts and time online across Vienna’s 23 districts with {proName}.</p>
            <MemberSignIn market label="Open market dashboard" onAccess={() => setAccess(true)} />
            <div className={s.keyLinks}>
              <a className="beta-link" href="/mcp/account">Claim your keys</a>
              <a className="beta-link" href="/mcp#access">Get {proName}</a>
            </div>
          </div>
          <GuestMap district={district} />
        </div>
      </div>
    </section> : <div className="wrap">
        <header className={s.heading}>
          <div><h1>Vienna property market <span>Pro</span></h1>
            <p>{report ? `${number.format(report.tracked)} purchase ads tracked in ${place}` : 'Apartments for sale'} · <SignOut /></p></div>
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
            <div className={s.overview} id="market-trends" tabIndex={-1} data-enter="">
              <Trend report={report} index={index} select={select} metric={metric} setMetric={setMetric} />
              <DistrictMap data={report.districts} district={district} choose={setDistrict} />
            </div>
            <div className={s.live}>
              <p><b>{monthName(report.current, true)} so far</b> {number.format(current!.added)} new · {number.format(current!.offline)} offline</p>
              <p><b>{number.format(report.active)} active</b> {report.liveAsk ? euro(report.liveAsk) + '/m² median' : ''}{report.knownOpening > 0 && ` · ${number.format(report.lower)} of ${number.format(report.knownOpening)} below opening ask`}</p>
              <a href={listingsHref}>View listings in {place}</a>
            </div>
            <p className={s.cadence}>Recent ads are scheduled for checks every 4 hours. {report.lastCheck
              ? `Last attempt here ${clock.format(report.lastCheck)} Vienna time.` : 'No checks logged here yet.'}</p>
            <MonthReview report={report} index={index} />
            <Timing months={report.months} place={place} select={(i, key) => { select(i); setMetric(key); }} />
            <Publishers report={report} index={index} />
            <Archive key={index} rows={report.recent[report.months[index].month] ?? []} month={report.months[index].month} />
            <Method report={report} />
          </>}
      </div>}
      {access && <footer className={`wrap ${s.credit}`}>{mapCredit}</footer>}
  </main>;
}
