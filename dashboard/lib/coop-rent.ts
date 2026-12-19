export type Bucket = { value: string; label: string; min?: number; max?: number };

export const RENT_BUCKETS = [
  { value: '0-500', label: 'up to €500', max: 500 },
  { value: '500-749', label: '€500–749', min: 500, max: 749 },
  { value: '750-999', label: '€750–999', min: 750, max: 999 },
  { value: '1000-', label: '€1,000+', min: 1000 },
];

/** The VALUES are the German strings stored in `special_features` and matched
 * verbatim by the `$in` query — only the visible label is translated. Renaming
 * a value here would silently stop matching every scraped row. */
export const FEATURE_OPTIONS = [
  { value: 'Garten', label: 'Garden' },
  { value: 'Loggia', label: 'Loggia' },
  { value: 'Balkon', label: 'Balcony' },
  { value: 'Terrasse', label: 'Terrace' },
] as const;

// Rooms are matched on the rounded value the UI shows, so 2.5 Zimmer lands in
// the "3" bucket exactly as `Math.round` did client-side.
export const ROOM_BUCKETS: Bucket[] = [
  { value: '1', label: '1', min: 0.5, max: 1.49 },
  { value: '2', label: '2', min: 1.5, max: 2.49 },
  { value: '3', label: '3', min: 2.5, max: 3.49 },
  { value: '4', label: '4+', min: 3.5 },
];

// Bounds are contiguous (not >=51/>=75 as the mygewo labels might suggest) so a
// float area like 50.4 m² — routine given real scraped values (e.g. 70.09) —
// always falls in exactly one bucket instead of none.
export const AREA_BUCKETS: Bucket[] = [
  { value: '0-50', label: 'up to 50 m²', max: 50 },
  { value: '51-74', label: '51–74 m²', min: 50.01, max: 74 },
  { value: '75-99', label: '75–99 m²', min: 74.01, max: 99 },
  { value: '100-', label: '100 m²+', min: 99.01 },
];

export const CAPITAL_BUCKETS: Bucket[] = [
  { value: '0-5000', label: 'up to €5,000', max: 5000 },
  { value: '5000-9999', label: '€5,000–9,999', min: 5000, max: 9999 },
  { value: '10000-19999', label: '€10,000–19,999', min: 10000, max: 19999 },
  { value: '20000-', label: '€20,000+', min: 20000 },
];

/** An empty or junk box means "no bound" — NOT 0. `Number('')` is 0, which would
 * silently clamp `area_m2 >= 0` onto the query and read as a real filter.
 * Negative bounds are meaningless here and rejected the same way. */
export function numParam(v: string | undefined): number | null {
  if (typeof v !== 'string' || v.trim() === '') return null;
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 ? n : null;
}
