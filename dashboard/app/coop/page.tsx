import { developerOffers } from '@/lib/default-tab-cache';
import { providerLink } from '@/lib/listing-link';
import { listingMapUrl } from '@/lib/location-label';
import { listingLocation } from '@/lib/listing-location';
import { surroundings } from '@/lib/nearby-places';
import { validateDistrict } from '@/lib/validators';
import { pageInfo } from '@/lib/site';
import { directory, withoutFunds } from '@/lib/coop-directory';
import { getDb } from '@/lib/mongodb';
import { Document } from 'mongodb';
import { AREA_BUCKETS, CAPITAL_BUCKETS, FEATURE_OPTIONS, RENT_BUCKETS, ROOM_BUCKETS, numParam, type Bucket } from '@/lib/coop-rent';
import { coopOffers, coopSort, type CoopSort } from '@/lib/coop-sort';
import { coopBaseQuery, monthlyRent, upfrontContribution } from '@/lib/coop-query';
import { comparableLabel } from '@/lib/contribution';
import { lastChecked, moveInCosts, moveInTotal, moveInWithin } from '@/lib/move-in-costs';
import { detailPhotos } from '@/lib/listing-photo';
import { MAX_CONTRIBUTION_EUR } from '@/lib/coop-limits';
import { CoopSearch } from '@/components/CoopSearch';
import { CoopResults, type CoopRow } from '@/components/CoopResults';
import { CoopFilters } from '@/components/CoopFilters';
import './coop.css';

export const dynamic = 'force-dynamic';
export const metadata = pageInfo('/coop', 'Vienna co-op rentals from builders', 'Compare Vienna co-op flats by rent, district and upfront contribution. Browse offers directly from builders.');

// Shared with /api/listings/map so this page and the map agree on what a
// listable co-op unit is — see lib/coop-query.ts for the full rationale.
const BASE_QUERY = coopBaseQuery();

type Filters = {
  q: string;
  bezirk: string;
  /** Legacy exact-match URL param. The heavy "Alle Bauträger" dropdown it drove
   * was replaced by the free-text `q` box, but old bookmarks and Telegram deep
   * links still carry `?bautraeger=OEVW`, so the param stays honoured. */
  bautraeger: string;
  /** Legacy bucket params (`?rooms=4`, `?area=75-99`). The chips they drove are
   * now min/max boxes; kept so existing links don't silently widen to "all". */
  rooms: string[];
  area: string[];
  roomsMin: number | null;
  roomsMax: number | null;
  areaMin: number | null;
  areaMax: number | null;
  rentMax: number | null;
  capitalMax: number | null;
  rent: string[];
  capital: string[];
  feature: string[];
};

/** User input is interpolated into a Mongo `$regex`, so every metacharacter has
 * to be neutralised first. Unescaped, a search for `(a+)+$` becomes catastrophic
 * backtracking (ReDoS) against every row BASE_QUERY admits, and even a stray `.`
 * silently over-matches. */
function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** `null` on both ends means "no constraint" — distinct from a 0 bound. A min
 * above the max yields an unsatisfiable range that matches nothing, which is the
 * same choice the bucket path makes for an unmatchable filter (see below). */
function rangeClause(min: number | null, max: number | null): Document | null {
  if (min == null && max == null) return null;
  const r: Document = {};
  if (min != null) r.$gte = min;
  if (max != null) r.$lte = max;
  return r;
}

/** Filters run in MongoDB, NOT in JS over the fetched page: filtering client-side
 * would only ever search the first page of rows, so a match older than that
 * would silently not exist. */
function buildQuery(f: Filters): Document {
  // Each group can carry its own $or. The base query runs before deduplication.
  const and: Document[] = [];
  if (f.bezirk) and.push({ bezirk: f.bezirk });
  if (f.bautraeger) and.push({ bautraeger: f.bautraeger });
  if (f.q) {
    // Substring, case-insensitive, across the three human-readable name fields —
    // typing "ÖVW" narrows to a builder, "Thomas-Morus" to a street. Unanchored
    // + case-insensitive can't use an index, but BASE_QUERY has already reduced
    // the candidate set to Wien co-op rentals (tens of rows), not all listings.
    const rx = { $regex: escapeRegex(f.q), $options: 'i' };
    and.push({ $or: [{ bautraeger: rx }, { address: rx }, { title: rx }] });
  }
  // Rooms match the ROUNDED value the card renders (`Math.round(r.rooms)`), so
  // "von 3" includes a 2,5-Zimmer unit that displays as "3 Zimmer" — the same
  // convention ROOM_BUCKETS encodes with its 2.5/3.49 bounds. Without this a
  // user filtering "3" would not see a row the page labels "3 Zimmer".
  const rooms = rangeClause(
    f.roomsMin == null ? null : f.roomsMin - 0.5,
    f.roomsMax == null ? null : f.roomsMax + 0.49,
  );
  if (rooms) and.push({ rooms });
  // Area matches the raw m² value: an open "ab 75 m²" needs none of the .01
  // nudging AREA_BUCKETS uses to keep its closed buckets disjoint.
  const areaM2 = rangeClause(f.areaMin, f.areaMax);
  if (areaM2) and.push({ area_m2: areaM2 });
  // Budget limits require a disclosed amount. An explicit €0 is valid. Alerts apply capital_max to the contribution alone.
  if (f.rentMax != null) and.push({ price_total: { $gt: 0, $lte: f.rentMax } });
  if (f.capitalMax != null) and.push(moveInWithin(f.capitalMax));
  for (const [field, buckets, selected] of [
    ['rooms', ROOM_BUCKETS, f.rooms],
    ['area_m2', AREA_BUCKETS, f.area],
    ['price_total', RENT_BUCKETS, f.rent],
    ['own_funds', CAPITAL_BUCKETS, f.capital],
  ] as [string, Bucket[], string[]][]) {
    const clauses = bucketClauses(field, buckets, selected);
    // An unknown bucket value must not silently widen the result set — an
    // active-but-unmatchable filter yields nothing rather than everything.
    if (selected.length) and.push(clauses.length ? { $or: clauses } : { _id: null });
  }
  // OR-within-category, same as every other filter here — confirmed live on
  // mygewo.at: checking a 2nd Freifläche WIDENS the result count, it doesn't
  // narrow it (their checkboxes are "any of", not "all of").
  if (f.feature.length) and.push({ special_features: { $in: f.feature } });
  return and.length ? { $and: and } : {};
}

async function getCoopListings(
  filters: Filters, sort: CoopSort, useCache: boolean,
): Promise<{
  rows: CoopRow[];
  builders: string[];
  counts: Record<string, number>;
  dbUp: boolean;
}> {
  const db = getDb();
  if (!db) return { rows: [], builders: [], counts: {}, dbUp: false };
  const coll = db.collection<Document>('listings');
  const load = async () => {
    const query = buildQuery(filters);
    const [{ docs, counts }, allBuilders] = await Promise.all([
      coopOffers(coll, query, sort),
      coll.distinct('bautraeger', BASE_QUERY),
    ]);
    const strings = (v: unknown[]) =>
      v.filter((d): d is string => typeof d === 'string' && d.length > 0).sort();
    const builders = strings(allBuilders as unknown[]);
    const rows = docs.map((d): CoopRow => {
      const location = listingLocation(d);
      const photo = detailPhotos(d)[0];
      return {
        id: String(d._id),
        url: '/dashboard/listings/' + d._id,
        mapHref: location.coordinates && monthlyRent(d.price_total) && d.title
          ? listingMapUrl(String(d._id), new URLSearchParams({ genossenschaft: 'true', district: d.bezirk as string })) : undefined,
        coordinateSource: location.coordinate_source,
        title: (d.title as string) ?? null,
        address: location.entrance_label ?? location.street_label ?? (d.address as string) ?? null,
        bezirk: (d.bezirk as string) ?? null,
        rooms: typeof d.rooms === 'number' ? d.rooms : null,
        area_m2: typeof d.area_m2 === 'number' ? d.area_m2 : null,
        price_total: monthlyRent(d.price_total),
        own_funds: upfrontContribution(d.own_funds),
        comparableFunds: comparableLabel(d),
        extraCosts: moveInCosts(d).extra,
        moveIn: filters.capitalMax == null ? undefined : moveInTotal(d),
        checked: lastChecked(d)?.date,
        bautraeger: (d.bautraeger as string) ?? null,
        builder_url: providerLink(d.builder_url, d.url),
        image_url: photo ?? null,
        entrance: !photo && location.coordinate_source === 'exact' ? location.coordinates : null,
        ...surroundings(location),
        special_features: Array.isArray(d.special_features) ? (d.special_features as string[]) : [],
        posted: ago(typeof d.processed_at === 'number' ? d.processed_at : null),
      };
    });
    return { rows, builders, counts, dbUp: true };
  };
  try {
    return useCache ? (await developerOffers.read('newest', load)).page : await load();
  } catch {
    return { rows: [], builders: [], counts: {}, dbUp: false };
  }
}

function ago(ts: number | null): string | null {
  if (!ts) return null;
  const secs = Math.floor(Date.now() / 1000) - ts;
  if (secs < 0) return null;
  const d = Math.floor(secs / 86400);
  if (d >= 1) return `${d} ${d === 1 ? 'day' : 'days'} ago`;
  const h = Math.floor(secs / 3600);
  if (h >= 1) return `${h} h ago`;
  const m = Math.max(1, Math.floor(secs / 60));
  return `${m} min ago`;
}

/** Bucket → a Mongo range on `field`. Bounds are inclusive on both ends where
 * the mygewo labels overlap (€500–749 next to "bis €500"), matching the JS
 * predicates this replaced. */
function bucketClauses(field: string, buckets: Bucket[], selected: string[]): Document[] {
  return selected.flatMap((v) => {
    const b = buckets.find((x) => x.value === v);
    if (!b) return [];
    const range: Document = {};
    if (b.min != null) range.$gte = b.min;
    if (b.max != null) range.$lte = b.max;
    return [{ [field]: range }];
  });
}

function toArray(v: string | string[] | undefined): string[] {
  if (!v) return [];
  return Array.isArray(v) ? v : [v];
}

/** Long enough for any Bauträger or street name; a cap keeps a pathological URL
 * from becoming a huge regex. */
const Q_MAX_LEN = 100;

type Search = {
  sort?: string;
  q?: string;
  bezirk?: string;
  bautraeger?: string;
  rooms?: string | string[];
  area?: string | string[];
  rooms_min?: string;
  rooms_max?: string;
  area_min?: string;
  area_max?: string;
  rent_max?: string;
  capital_max?: string;
  rent?: string | string[];
  capital?: string | string[];
  feature?: string | string[];
};

export default async function CoopPage({
  searchParams,
}: {
  searchParams: Promise<Search>;
}) {
  const sp = await searchParams;

  // Apply GET parameters in MongoDB so the search covers the whole inventory.
  const sort = coopSort(sp.sort);
  const q = (typeof sp.q === 'string' ? sp.q : '').trim().slice(0, Q_MAX_LEN);
  const bezirk = validateDistrict(typeof sp.bezirk === 'string' ? sp.bezirk : null) ?? '';
  const bautraeger = typeof sp.bautraeger === 'string' ? sp.bautraeger : '';
  const rooms = toArray(sp.rooms);
  const area = toArray(sp.area);
  const roomsMin = numParam(sp.rooms_min);
  const roomsMax = numParam(sp.rooms_max);
  const areaMin = numParam(sp.area_min);
  const areaMax = numParam(sp.area_max);
  const rentMax = numParam(sp.rent_max);
  const capitalMax = numParam(sp.capital_max);
  const rent = toArray(sp.rent);
  const capital = toArray(sp.capital);
  const feature = toArray(sp.feature);

  const { rows: filtered, builders, counts, dbUp } = await getCoopListings({
    q,
    bezirk,
    bautraeger,
    rooms,
    area,
    roomsMin,
    roomsMax,
    areaMin,
    areaMax,
    rentMax,
    capitalMax,
    rent,
    capital,
    feature,
  }, sort, Object.keys(sp).length === 0);

  // Old shared searches used exact builders and repeatable room/size buckets.
  // Keep them as removable controls so the next GET doesn't widen the search.
  const saved = [
    ...(bautraeger ? [{ name: 'bautraeger', value: bautraeger, label: bautraeger }] : []),
    ...rooms.map(value => ({
      name: 'rooms', value,
      label: (ROOM_BUCKETS.find(b => b.value === value)?.label ?? value) + (value === '1' ? ' room' : ' rooms'),
    })),
    ...area.map(value => ({
      name: 'area', value, label: AREA_BUCKETS.find(b => b.value === value)?.label ?? value,
    })),
  ];
  const active = [roomsMin, roomsMax, areaMin, areaMax].filter(n => n != null).length
    + rent.length + capital.length + feature.length + saved.length;

  const chipGroup = (name: string, options: readonly Bucket[], selected: string[]) => (
    <div className="coop-choices">
      {options.map(opt => (
        <label key={opt.value} data-testid={`filter-${name}-${opt.value}`}>
          <input type="checkbox" name={name} value={opt.value}
            defaultChecked={selected.includes(opt.value)} className="sr-only" />
          {opt.label}
        </label>
      ))}
    </div>
  );

  const budget = (name: 'rent' | 'capital', value: number | null) => {
    const label = name === 'rent' ? 'Max rent (€)' : 'Cash to move in (€)';
    return <label>
      <span>{name === 'rent' ? 'Max rent / month' : 'Cash to move in'}</span>
      <input type="number" inputMode="decimal" name={name + '_max'} min="0" step="0.01"
        max={name === 'capital' ? MAX_CONTRIBUTION_EUR : undefined} defaultValue={value ?? ''}
        placeholder="Any" aria-label={label} data-testid={`filter-${name}-max`} />
    </label>;
  };

  const rangeInputs = (name: string, min: number | null, max: number | null, unit: string) => (
    <div className="coop-range">
      {(['min', 'max'] as const).map(bound => (
        <input key={bound} type="number" name={`${name}_${bound}`} min="0" step="any"
          defaultValue={(bound === 'min' ? min : max) ?? ''}
          placeholder={bound === 'min' ? 'From' : 'To'}
          aria-label={`${unit} ${bound === 'min' ? 'from' : 'to'}`}
          data-testid={`filter-${name}-${bound}`} />
      ))}
    </div>
  );

  return (
    <main id="top" tabIndex={-1} className="wrap coop" data-testid="coop-page">
      <CoopSearch q={q} bezirk={bezirk} maxLength={Q_MAX_LEN} builders={builders} sort={sort}
        filters={{ bautraeger, rooms, area, rent, capital, feature, rooms_min: roomsMin, rooms_max: roomsMax,
          area_min: areaMin, area_max: areaMax, rent_max: rentMax, capital_max: capitalMax }}>
        <div className="coop-budgets">
          {budget('rent', rentMax)}
          {budget('capital', capitalMax)}
        </div>
        <CoopFilters active={active}>
          {saved.length > 0 && (
            <fieldset className="coop-saved">
              <legend>Saved filters</legend>
              <div className="coop-choices">
                {saved.map(({ name, value, label }, i) => (
                  <label key={name + i}>
                    <input type="checkbox" name={name} value={value} defaultChecked />
                    {label}
                  </label>
                ))}
              </div>
            </fieldset>
          )}
          <div className="coop-dimensions">
            <fieldset><legend>Rooms</legend>{rangeInputs('rooms', roomsMin, roomsMax, 'rooms')}</fieldset>
            <fieldset><legend>Size (m²)</legend>{rangeInputs('area', areaMin, areaMax, 'm²')}</fieldset>
          </div>
          <fieldset><legend>Monthly rent</legend>{chipGroup('rent', RENT_BUCKETS, rent)}</fieldset>
          <fieldset><legend>Upfront contribution</legend>{chipGroup('capital', CAPITAL_BUCKETS, capital)}</fieldset>
          <fieldset><legend>Outdoor space</legend>{chipGroup('feature', FEATURE_OPTIONS, feature)}</fieldset>
        </CoopFilters>
      </CoopSearch>
      <CoopResults rows={filtered} districtCounts={counts} dbUp={dbUp} sort={sort} district={bezirk} />
      <nav aria-label="More co-op searches" className="flex flex-wrap gap-x-6 mt-8 underline underline-offset-4">
        <a href={directory.en}>Co-ops by district</a>
        <a href={withoutFunds.en}>Co-ops with no upfront contribution</a>
      </nav>
    </main>
  );
}
