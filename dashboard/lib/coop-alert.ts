import { AREA_BUCKETS, CAPITAL_BUCKETS, FEATURE_OPTIONS, RENT_BUCKETS, ROOM_BUCKETS, numParam, type Bucket } from './coop-rent';
import { validateDistrict } from './validators';

export const choices = {
  rooms: ROOM_BUCKETS, area: AREA_BUCKETS, rent: RENT_BUCKETS, capital: CAPITAL_BUCKETS, feature: FEATURE_OPTIONS,
};
export const groups = Object.keys(choices) as (keyof typeof choices)[];
export type Selection = Partial<Record<keyof typeof choices, string[]>> & {
  q?: string; bautraeger?: string; rounded_rooms?: boolean; strict_budget?: boolean;
};

const bounds = {
  min_rooms: 'rooms_min', max_rooms: 'rooms_max', min_area: 'area_min', max_area: 'area_max',
  max_price: 'rent_max', max_contribution: 'capital_max',
};
export type AlertFilters = Selection & Partial<Record<keyof typeof bounds, number>> & { district?: string };

// Show a plausible example within both the presets and the typed limits.
// Omit a detail if the filters leave no whole number to display.
export function sampleDetails(f: AlertFilters) {
  function pick(key: 'rooms' | 'area' | 'rent' | 'capital', preferred: number, min: number, max = Infinity) {
    const selected = f[key];
    const ranges: Pick<Bucket, 'min' | 'max'>[] = selected?.length
      ? choices[key].filter(band => selected.includes(band.value))
      : [{}];
    for (const range of ranges) {
      const lo = Math.ceil(Math.max(min, range.min ?? 0));
      const hi = Math.floor(Math.min(max, range.max ?? Infinity));
      if (lo <= hi) return Math.max(lo, Math.min(preferred, hi));
    }
    return null;
  }
  return {
    rooms: pick('rooms', 3, f.min_rooms ?? 1, f.max_rooms),
    area: pick('area', 65, f.min_area ?? 1, f.max_area),
    rent: pick('rent', 890, 1, f.max_price),
    funds: pick('capital', 0, 0, f.max_contribution),
  };
}

export function editSearch(f: AlertFilters, transfers: boolean) {
  const params = new URLSearchParams();
  if (f.district) params.set('bezirk', f.district);
  if (f.q) params.set('q', f.q);
  if (!transfers) {
    if (f.bautraeger) params.set('bautraeger', f.bautraeger);
    for (const name of groups) for (const value of f[name] ?? []) params.append(name, value);
    for (const key of Object.keys(bounds) as (keyof typeof bounds)[]) {
      if (f[key] != null) params.set(bounds[key], String(f[key]));
    }
  }
  return (transfers ? '/coop/private' : '/coop') + (params.size ? '?' + params : '');
}

// Only retain search criteria across checkout in this tab. Delivery details,
// keys and arbitrary URL parameters must never become part of this draft.
const draftKey = 'coop-alert-search';
export function rememberSearch() {
  const params = new URLSearchParams(location.search);
  if (!params.has('feed')) return;
  const draft = new URLSearchParams();
  for (const key of ['feed', 'district', 'q', 'bautraeger', ...groups, ...Object.values(bounds)]) {
    for (const value of params.getAll(key)) draft.append(key, value);
  }
  try { sessionStorage.setItem(draftKey, draft.toString()); } catch { /* Storage is optional. */ }
}

export function readSearch() {
  let params = new URLSearchParams(location.search);
  try {
    const draft = sessionStorage.getItem(draftKey);
    if (!params.has('feed') && !params.has('district') && draft) {
      params = new URLSearchParams(draft);
      history.replaceState(history.state, '', '/alerts?' + params);
    }
    sessionStorage.removeItem(draftKey);
  } catch { /* A signed-out visitor can still follow a shared URL. */ }
  const transfers = params.get('feed') === 'private';
  const selection: Selection = {};
  const q = params.get('q')?.trim().slice(0, transfers ? 80 : 100);
  if (q) selection.q = q;
  if (!transfers) {
    const builder = params.get('bautraeger');
    if (builder) selection.bautraeger = builder.slice(0, 100);
    for (const key of groups) {
      const values = [...new Set(params.getAll(key))];
      if (values.length) selection[key] = values;
    }
    if (params.get('rooms_min') || params.get('rooms_max')) selection.rounded_rooms = true;
    if (params.get('rent_max') || params.get('capital_max')) selection.strict_budget = true;
  }
  const fields = Object.fromEntries(Object.entries(bounds).map(([key, param]) =>
    [key, String(numParam(params.get(param) ?? undefined) ?? '')])) as Record<keyof typeof bounds, string>;
  return { transfers, selection, fields, district: validateDistrict(params.get('district')) ?? '' };
}

function range(from: number | undefined, to: number | undefined, unit: string) {
  if (from == null && to == null) return '';
  const count = from == null ? 'Up to ' + to : to == null ? 'From ' + from : from + '–' + to;
  return count + ' ' + (unit === 'rooms' && (to ?? from) === 1 ? 'room' : unit);
}

export function selectionLabels(f: Selection) {
  const labels = [];
  if (f.q) labels.push('“' + f.q + '”');
  if (f.bautraeger) labels.push(f.bautraeger);
  for (const group of groups) {
    const values = f[group];
    if (!values?.length) continue;
    const label = values.map(value => choices[group].find(item => item.value === value)?.label ?? value).join(' or ');
    const suffix = group === 'rent' ? ' rent' : group === 'capital' ? ' contribution'
      : group === 'rooms' ? (label === '1' ? ' room' : ' rooms') : '';
    labels.push(label + suffix);
  }
  return labels;
}

export function describeFilters(f?: AlertFilters | null) {
  if (!f) return '';
  return [f.district,
    f.max_price != null && 'Up to €' + f.max_price.toLocaleString('en-GB') + '/month',
    f.max_contribution != null && 'Up to €' + f.max_contribution.toLocaleString('en-GB') + ' contribution',
    range(f.min_rooms, f.max_rooms, 'rooms'), range(f.min_area, f.max_area, 'm²'),
    ...selectionLabels(f),
  ].filter(Boolean).join(' · ');
}
