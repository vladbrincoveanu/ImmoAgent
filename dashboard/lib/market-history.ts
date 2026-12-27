import type { Document } from 'mongodb';
import { DISTRICT_CENTROIDS } from './district-centroids';

const day = 86_400_000;
const vienna = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Vienna' });
export const dayOf = (ms: number) => vienna.format(ms);
const monthOf = (ms: number) => dayOf(ms).slice(0, 7);
const shiftDay = (date: string, delta: number) => new Date(Date.parse(date) + delta * day).toISOString().slice(0, 10);

export function monthOffset(month: string, delta: number) {
  const [year, index] = month.split('-').map(Number);
  return new Date(Date.UTC(year, index - 1 + delta, 1)).toISOString().slice(0, 7);
}

export function timestamp(value: unknown, now: number) {
  let ms = NaN;
  if (value instanceof Date) ms = value.getTime();
  else if (typeof value === 'string' && /^\d{4}-\d\d-\d\d/.test(value)) {
    ms = Date.parse(/T/.test(value) && !/(Z|[+-]\d\d:?\d\d)$/i.test(value) ? value + 'Z' : value);
  } else if (typeof value === 'number') {
    ms = value >= 1e18 ? value / 1e6 : value >= 1e15 ? value / 1000 : value >= 1e12 ? value : value * 1000;
  }
  return ms >= 1e12 && ms <= now ? ms : null;
}

export function median(values: number[]) {
  if (!values.length) return null;
  values.sort((a, b) => a - b);
  const mid = Math.floor(values.length / 2);
  const value = values.length % 2 ? values[mid] : (values[mid - 1] + values[mid]) / 2;
  return Math.round(value * 10) / 10;
}

// Exact, linearly interpolated quartiles. Missing estimates never become zeros.
export function distribution(values: unknown[]) {
  const sorted = values.filter((v): v is number => v === 0 || positive(v)).sort((a, b) => a - b);
  function percentile(p: number) {
    if (!sorted.length) return null;
    const i = (sorted.length - 1) * p;
    const low = sorted[Math.floor(i)];
    return Math.round(100 * (low + (i % 1) * (sorted[Math.ceil(i)] - low))) / 100;
  }
  return { n: sorted.length, p25: percentile(.25), median: percentile(.5), p75: percentile(.75) };
}

// backlogIn and backlogOut hold ads recorded while tracking caught up. Their dates say when we looked.
function bucket() {
  return { asks: [] as number[], durations: [] as number[], soldDays: [] as number[],
    added: 0, offline: 0, sold: 0, relisted: 0, paired: 0, reduced: 0, backlogIn: 0, backlogOut: 0 };
}
type Bucket = ReturnType<typeof bucket>;

function summary(b: Bucket) {
  const { asks, durations, soldDays, ...counts } = b;
  return { ...counts, timed: durations.length, priced: asks.length, days: median(durations),
    soldDays: median(soldDays), soldTimed: soldDays.length, ask: median(asks), reducedPct: b.paired ? Math.round(b.reduced / b.paired * 100) : null };
}
export type Month = ReturnType<typeof summary> & { month: string; partial?: boolean };

// Active ads in one group: asking prices per m², totals, floor areas and recorded price cuts.
function cell() {
  return { rates: [] as number[], prices: [] as number[], areas: [] as number[], known: 0, lower: 0 };
}
type Cell = ReturnType<typeof cell>;
function describe(key: string, c: Cell) {
  return { key, ...distribution(c.rates), price: median(c.prices), area: median(c.areas), known: c.known, lower: c.lower };
}
export type Group = ReturnType<typeof describe>;

const budgets = [200, 300, 400, 500, 750, 1000];
const groupings = {
  rooms: (row: Document) => positive(row.rooms) ? String(Math.min(5, Math.max(1, Math.round(row.rooms)))) : null,
  size: (row: Document) => row.area_m2 < 50 ? 'small' : row.area_m2 < 80 ? 'medium' : 'large',
  budget: (row: Document) => String(budgets.find(limit => row.price_total < limit * 1000) ?? 'more'),
  // The portals' own wording. Most other values are free text and stay out.
  condition: (row: Document) => /^erstbezug/i.test(row.condition) ? 'new'
    : /sanierungsbed|renovierungsbed|unsaniert/i.test(row.condition) ? 'renovate' : null,
  portal: (row: Document, source: string) => source,
};
export type Grouping = keyof typeof groupings;

// Three or more days without a scan hide when ads appeared or left. The first scan afterwards records them at once.
export function scanGaps(scans: Iterable<unknown>, now: number) {
  const days = [...new Set(Array.from(scans, v => timestamp(v, now)).filter(ms => ms != null).map(dayOf))].sort();
  const gaps: { from: string; to: string; resumed: string | null }[] = [];
  days.forEach((date, i) => {
    const next = days[i + 1] ?? shiftDay(dayOf(now), 1);
    if (Date.parse(next) - Date.parse(date) > 3 * day) {
      gaps.push({ from: shiftDay(date, 1), to: shiftDay(next, -1), resumed: days[i + 1] ?? null });
    }
  });
  return gaps;
}
export type Withdrawal = {
  title: string; district: string; source: string; first: number | null; start: number | null;
  end: number; returned: number | null; opening: number | null; last: number | null; sold: boolean;
};

function group(map: Map<string, Bucket>, key: string) {
  if (!map.has(key)) map.set(key, bucket());
  return map.get(key)!;
}

const positive = (v: unknown): v is number => typeof v === 'number' && v > 0 && Number.isFinite(v);
const name = (v: unknown) => typeof v === 'string' ? v.trim().replace(/\s+/g, ' ').slice(0, 100) : '';

// Keep a narrow projection. Full listing documents include images and descriptions.
// The unit is a portal ad. Two agencies advertising the same flat can take their ads down on different days.
export const marketProjection = {
  title: 1, bezirk: 1, agency_name: 1, source_enum: 1, source: 1, price_total: 1,
  area_m2: 1, rooms: 1, condition: 1, price_at_removal: 1, processed_at: 1,
  // Only the opening price is used. Avoid transferring every observation on every ad.
  price_at_scrape: { $ifNull: ['$price_at_scrape', { $cond: [
    { $isArray: '$price_history' },
    { $let: { vars: { first: { $first: '$price_history' } }, in: '$$first.price_total' } },
    null,
  ] }] },
  first_scraped_at: 1, first_seen_estimated: 1, listing_status: 1, taken_at: 1, offline_reason: 1,
  url_is_valid: 1, availability_checked_at: 1, availability_result: 1, purchase_reserved: 1,
  'relist_events.delisted_at': 1, 'relist_events.republished_at': 1, 'relist_events.reason': 1,
  'relist_events.price_at_removal': 1, 'relist_events.price_at_relist': 1, 'relist_events.agency_name': 1,
};

// When an ad returns the writer moves its earlier removal into relist_events.
// Keep each interval's dates, prices and publisher status together for both reports.
export function listingHistory(row: Document, now: number) {
  // Older ads have no first_scraped_at. The record's own creation time is the same moment: where both
  // exist they fall on the same day. A record rebuilt under a new id keeps the earlier of the two.
  const scraped = row.first_seen_estimated ? null : timestamp(row.first_scraped_at, now);
  const stored = typeof row._id?.getTimestamp === 'function' ? timestamp(row._id.getTimestamp(), now) : null;
  const first = scraped && stored ? Math.min(scraped, stored) : scraped ?? stored;
  const original = row.price_at_scrape ?? row.price_history?.[0]?.price_total;
  const periods = [];
  let start = first;
  let opening: unknown = original;
  for (const event of Array.isArray(row.relist_events) ? row.relist_events : []) {
    const end = timestamp(event?.delisted_at, now);
    const returned = timestamp(event?.republished_at, now);
    if (returned && ((start && returned < start) || (end && returned < end))) continue;
    periods.push({ start, opening, end: start && end && end < start ? null : end, returned,
      last: event?.price_at_removal, sold: event?.reason === 'sold', company: name(event?.agency_name) });
    start = returned;
    opening = event?.price_at_relist;
  }
  const end = row.listing_status === 'taken' && timestamp(row.taken_at, now);
  if (end && (!start || end >= start)) periods.push({ start, opening, end, returned: null,
    last: row.price_at_removal ?? row.price_total, sold: row.offline_reason === 'sold', company: name(row.agency_name) });
  // The spell still running, for ads that are not marked as taken.
  return { first, original, periods, open: row.listing_status === 'taken' ? null : start };
}

// Kaplan-Meier: ads still online count for as long as we have followed them, so a young record does not
// favour the ads that left quickly. A horizon needs 20 ads followed that long, or gone and first seen that long ago.
export function goneWithin(spells: { days: number; ended: boolean; followed: number }[], horizons = [7, 14, 30, 60, 90]) {
  const sorted = [...spells].sort((a, b) => a.days - b.days || Number(b.ended) - Number(a.ended));
  let online = 1, i = 0;
  return horizons.map(limit => {
    for (; i < sorted.length && sorted[i].days <= limit; i++) if (sorted[i].ended) online *= 1 - 1 / (sorted.length - i);
    return { days: limit, pct: spells.filter(spell => spell.followed >= limit).length >= 20 ? Math.round((1 - online) * 100) : null };
  });
}

export async function buildMarketReport(rows: AsyncIterable<Document> | Document[], district: string | null,
  now = Date.now(), scans: Iterable<unknown> = [], sized: (row: Document) => boolean = () => true) {
  const current = monthOf(now);
  // A full year of selectable months, each with a previous month and a year-ago reference.
  const months = Array.from({ length: 25 }, (_, i) => monthOffset(current, i - 24));
  const history = new Map(months.map(m => [m, bucket()]));
  const districts = new Map(Object.keys(DISTRICT_CENTROIDS).map(id => [id, cell()]));
  const sources = new Map<string, Map<string, Bucket>>();
  const agencies = new Map<string, Map<string, Bucket>>();
  const recent = new Map<string, Withdrawal[]>();
  const gaps = scanGaps(scans, now);
  const resumed = new Set(gaps.map(g => g.resumed));
  const days = new Map(Array.from({ length: 28 }, (_, i) => shiftDay(dayOf(now), i - 28)).map(date => [date,
    { day: date, added: 0, offline: 0, backlogIn: 0, backlogOut: 0, scanned: !gaps.some(g => g.from <= date && date <= g.to) }]));
  const stock = cell(), city = cell(), cuts: number[] = [];
  const spells: Parameters<typeof goneWithin>[0] = [];
  const segments = Object.fromEntries(Object.keys(groupings).map(key => [key, new Map<string, Cell>()])) as Record<Grouping, Map<string, Cell>>;
  let checked = 0, lastCheck = 0, tracked = 0, online = 0;

  // First pass: how many ads we followed on each portal in the last 90 days, and how many it gained or lost each day.
  // Ads online today would be a tighter base, but a portal we cannot read for a week would then rewrite its own past.
  const ads = [], followed = new Map<string, number>();
  const flow = new Map<string, { source: string; date: string; added: number; removed: number }>();
  function movement(source: string, date: string) {
    const key = `${source} ${date}`;
    if (!flow.has(key)) flow.set(key, { source, date, added: 0, removed: 0 });
    return flow.get(key)!;
  }
  const count = (map: Map<string, number>, key: string) => map.set(key, (map.get(key) ?? 0) + 1);
  for await (const row of rows) {
    if (!districts.has(row.bezirk)) continue;
    const source = name(row.source_enum) || name(row.source) || 'Unknown portal';
    const past = listingHistory(row, now);
    const observed = timestamp(row.processed_at, now);
    const live = row.listing_status !== 'taken' && row.url_is_valid !== false && !row.purchase_reserved &&
      !!observed && observed >= now - 7 * day;
    if (live) online++;
    if (observed && observed >= now - 90 * day) count(followed, source);
    const firstDay = past.first && dayOf(past.first);
    if (firstDay) movement(source, firstDay).added++;
    for (const { end } of past.periods) if (end) movement(source, dayOf(end)).removed++;
    ads.push({ row, source, live, observed, firstDay, ...past });
  }
  // A portal that gains or loses over 5% of those ads in a day is being caught up on, in both directions.
  // Mark neighbouring days once per sweep instead of recalculating dates for every ad and interval.
  const catchUp = new Set<string>(), incoming = new Set<string>();
  for (const { source, date, added, removed } of flow.values()) {
    const threshold = (followed.get(source) ?? 0) / 20;
    const surge = (n: number) => n >= 20 && n > threshold;
    if (!surge(added) && !surge(removed)) continue;
    for (const delta of [-1, 0, 1]) {
      const key = `${source} ${shiftDay(date, delta)}`;
      catchUp.add(key);
      if (surge(added)) incoming.add(key);
    }
  }
  // So is every portal on the first scan after a pause. Those dates are ours, not the market's.
  // They stay out of counts and durations.
  const backlog = (source: string, date: string) => resumed.has(date) || catchUp.has(`${source} ${date}`);
  // Ads we saw appear in the last 180 days, each followed until it left or until we last saw it.
  function follow(source: string, start: number | null, until: number | null, ended: boolean) {
    if (!start || !until || until <= start || start < now - 180 * day || backlog(source, dayOf(start))) return;
    spells.push({ days: (until - start) / day, ended, followed: (ended ? now - start : until - start) / day });
  }
  const sweeps = new Map<string, number>();

  for (const { row, source, live, observed, first, firstDay, original, periods, open } of ads) {
    // Only a surge of first sightings shows that we follow more ads than before. A pause merely delays them.
    if (firstDay && incoming.has(`${source} ${firstDay}`)) count(sweeps, firstDay);
    // Catch-up and coverage are judged on every ad. The floor-area selection only applies to the figures.
    if (!sized(row)) continue;
    const local = !district || district === row.bezirk;
    const agency = name(row.agency_name);
    if (live) {
      const groups = [city, districts.get(row.bezirk)!];
      if (local) {
        groups.push(stock);
        for (const key of Object.keys(groupings) as Grouping[]) {
          const label = groupings[key](row, source);
          if (label) groups.push(segments[key].get(label) ?? segments[key].set(label, cell()).get(label)!);
        }
        if (positive(original) && row.price_total < original) cuts.push((1 - row.price_total / original) * 100);
      }
      for (const group of groups) {
        group.rates.push(row.price_total / row.area_m2);
        group.prices.push(row.price_total);
        group.areas.push(row.area_m2);
        if (positive(original)) {
          group.known++;
          if (row.price_total < original) group.lower++;
        }
      }
    }
    if (local) {
      tracked++;
      const attempt = timestamp(row.availability_checked_at, now);
      lastCheck = Math.max(lastCheck, attempt ?? 0);
      if (live && attempt && attempt >= now - day && ['active', 'reachable'].includes(row.availability_result)) checked++;
      follow(source, open, observed, false);
    }

    function targets(month: string, company: string) {
      const total = history.get(month);
      if (!total || !local) return [];
      const list = [total];
      if (month >= months[11]) {
        for (const [map, label] of [[sources, source], [agencies, company]] as const) {
          if (!label) continue;
          if (!map.has(label)) map.set(label, new Map());
          list.push(group(map.get(label)!, month));
        }
      }
      return list;
    }

    const originalAgency = row.relist_events?.length ? name(row.relist_events[0]?.agency_name) : agency;
    if (firstDay) {
      const late = backlog(source, firstDay);
      const date = local && days.get(firstDay);
      if (date) date[late ? 'backlogIn' : 'added']++;
      for (const b of targets(firstDay.slice(0, 7), originalAgency)) {
        b[late ? 'backlogIn' : 'added']++;
        if (positive(original)) b.asks.push(original / row.area_m2);
      }
    }

    for (const { start, opening, end, last, sold, returned, company } of periods) {
      if (returned) for (const b of targets(monthOf(returned), agency)) b.relisted++;
      if (!end) continue;
      const endDay = dayOf(end);
      const month = endDay.slice(0, 7);
      const late = backlog(source, endDay);
      const date = local && days.get(endDay);
      if (date) date[late ? 'backlogOut' : 'offline']++;
      // A removal found during catch-up has no date. The ad counts as online until we last read it.
      if (local) follow(source, start, late ? (observed && observed <= end ? observed : null) : end, !late);
      const timed = start && !late && !backlog(source, dayOf(start));
      for (const b of targets(month, company)) {
        if (late) b.backlogOut++;
        else {
          b.offline++;
          if (sold) b.sold++;
          if (timed) {
            const duration = (end - start) / day;
            b.durations.push(duration);
            if (sold) b.soldDays.push(duration);
          }
        }
        if (positive(opening) && positive(last)) {
          b.paired++;
          if (last < opening) b.reduced++;
        }
      }
      if (!local || late || month < months[12]) continue;
      const list = recent.get(month) ?? [];
      if (list.length < 10 || end > list[list.length - 1].end) {
        list.push({ title: name(row.title) || 'Untitled listing', district: row.bezirk, source, first,
          start, end, returned, sold, opening: positive(opening) ? opening : null, last: positive(last) ? last : null });
        list.sort((a, b) => b.end - a.end);
        if (list.length > 10) list.pop();
        recent.set(month, list);
      }
    }
  }

  function breakdown(groups: Map<string, Map<string, Bucket>>) {
    return Array.from(groups, ([label, entries]) => ({
      label, months: Object.fromEntries(Array.from(entries, ([key, value]) => [key, summary(value)])),
    }));
  }
  // The last day on which catch-up added at least 1% to the ads we follow. Earlier counts cover fewer ads.
  const widened = [...sweeps].filter(([, n]) => n >= 20 && n >= online / 100).map(([date]) => date).sort().at(-1) ?? null;
  const week = [...days.values()].slice(-7);
  const total = (key: 'added' | 'offline' | 'backlogIn' | 'backlogOut') => week.reduce((sum, d) => sum + d[key], 0);
  return {
    asOf: now, current, tracked, active: stock.rates.length, liveAsk: median([...stock.rates]), lower: stock.lower, knownOpening: stock.known,
    checked, lastCheck: lastCheck || null,
    stock: { ...describe('', stock), cut: median(cuts) }, city: describe('', city),
    segments: Object.fromEntries(Object.entries(segments).map(([key, cells]) =>
      [key, Array.from(cells, ([label, c]) => describe(label, c))])) as Record<Grouping, Group[]>,
    staying: { followed: spells.length, gone: goneWithin(spells) },
    days: [...days.values()], widened, gaps: gaps.filter(g => g.to >= months[0]),
    // Weekly figures need seven full days of scans after tracking last widened.
    week: week.every(d => d.scanned && (!widened || d.day > widened))
      ? { added: total('added'), offline: total('offline'), backlog: total('backlogIn') + total('backlogOut') } : null,
    months: months.map(month => ({ month, ...summary(history.get(month)!),
      partial: (!!widened && month <= widened.slice(0, 7)) ||
        gaps.some(g => g.from.slice(0, 7) <= month && month <= (g.resumed ?? g.to).slice(0, 7)) })),
    districts: Array.from(districts, ([id, live]) => ({ id, live: describe(id, live) })),
    sources: breakdown(sources), agencies: breakdown(agencies), recent: Object.fromEntries(recent),
  };
}
export type MarketReport = Awaited<ReturnType<typeof buildMarketReport>>;
export type DistrictPrices = { id: string; live: Pick<Group, 'n' | 'median'> }[];

// The dashboard has 25 calendar buckets including empty months. Drop the
// month in progress before picking the most recent full year for both clients.
export function fullMarketMonths(months: Month[]) {
  return months.slice(0, -1).slice(-12);
}

export function buyingSignals(period: Month[]) {
  function pick(metric: 'days' | 'ask' | 'added' | 'reducedPct', base: 'timed' | 'priced' | 'added' | 'paired') {
    // Counts and durations from a month of partial tracking are not comparable. Price samples are.
    const eligible = period.filter(m => m[base] >= 30 && m[metric] != null && !(m.partial && base !== 'priced' && base !== 'paired'));
    if (eligible.length < 3) return null;
    eligible.sort((a, b) => (a[metric]! - b[metric]!) * (metric === 'ask' ? 1 : -1));
    return eligible[0][metric] === eligible[eligible.length - 1][metric] ? null : eligible[0];
  }
  return { ask: pick('ask', 'priced'), days: pick('days', 'timed'), added: pick('added', 'added'),
    reducedPct: pick('reducedPct', 'paired') };
}
