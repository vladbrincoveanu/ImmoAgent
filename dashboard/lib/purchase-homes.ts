import { advertisedFacts } from './ad-facts';
import type { Document } from 'mongodb';
import { timestamp } from './market-history';
import { isCommissionFree, hasCommissionConflict } from './commission-free';
import { tenureFacts } from './purchase-tenure';
import { listingLocation } from './listing-location';
import { validateDistrict } from './validators';
import requestPatterns from '../data/price-on-request.json';

const requestMarker = new RegExp(String.raw`(?<![\p{L}\p{N}_])(?:` +
  requestPatterns.join('|').replaceAll(' ', '\\s+') + String.raw`)(?![\p{L}\p{N}_])`, 'iu');

export function earliest(...dates: unknown[]) {
  const known = dates.filter((date): date is number => Number.isFinite(date));
  return known.length ? Math.min(...known) : null;
}

export function earliestSeen(row: Document) {
  // A record's own creation time dates older ads that were saved without a first sighting.
  const values = [row.first_scraped_at, row.first_seen_at, row._id?.getTimestamp?.(),
    ...(Array.isArray(row.price_history) ? row.price_history.flatMap((p: Document) => [p?.date, p?.recorded_at]) : [])];
  const seconds = (value: unknown) => (timestamp(value, Date.now() + 300000) ?? NaN) / 1000;
  const first = earliest(...values.map(seconds));
  // Every refresh moves processed_at, so it can only confirm an older date. Alone it would make the home new again.
  return first && earliest(first, seconds(row.processed_at));
}

export function rankingInput(ad: Document, address?: string): Document {
  const bezirk = validateDistrict(String(ad.bezirk ?? ''));
  const property = listingLocation({ address: address ?? ad.address, bezirk });
  const pin = !address && property.coordinate_source === 'exact' && ad.title
    ? listingLocation({ ...ad, bezirk }) : property;
  const point = pin.coordinate_source === 'exact' && pin.coordinates;
  return { ...ad, bezirk, entrance: point ? [point.lat, point.lon].map(n => n.toFixed(6)).join(',') : null };
}

// Preserve the publisher's ask and price history. Only the buyer-facing copy
// changes, including compulsory parking, the budget and the per-m² value.
export function buyerAd(ad: Document): Document {
  const facts = tenureFacts(ad);
  const enquiry = ad.price_on_request === true || [ad.title, ad.description, ad.purchase_description, ad.special_features]
    .flat().some(text => typeof text === 'string' && requestMarker.test(text));
  const price = facts.investor_only || facts.is_auction ? null : facts.owner_price ?? ad.price_total ?? null;
  // A published total may agree with the owner price but not the investor headline.
  const parking_treatment = facts.owner_price && ad.owner_parking_candidate &&
    ad.stated_package_eur === price + ad.parking_eur ? 'required_extra' : ad.parking_treatment;
  const total = parking_treatment === 'unclear' || price == null ? null :
    price + (parking_treatment === 'required_extra' ? ad.parking_eur : 0);
  const commission_free = isCommissionFree(ad);
  const commission_conflict = hasCommissionConflict(ad);
  const row = rankingInput({ ...ad, ...advertisedFacts(ad), ...facts, commission_free, commission_conflict, price_on_request: enquiry && !facts.owner_price,
    headline_price: ad.price_total ?? null, price_total: price, package_eur: total, parking_treatment,
    estimated_equity_eur: facts.owner_price && total !== ad.package_eur
      ? total && Number.isFinite(ad.estimated_down_pct) ? Math.round(total * ad.estimated_down_pct / 100) : null
      : ad.estimated_equity_eur,
    price_per_m2: price && ad.area_m2 > 0 ? price / ad.area_m2 : null,
    first_scraped_at: earliestSeen(ad), processed_at: (timestamp(ad.processed_at, Date.now() + 300000) ?? 0) / 1000 });
  identify(row, ad);
  row.price_excluded = facts.is_auction || facts.investor_only || facts.restricted_use || facts.leasehold_disclosed ||
    facts.possession.endsWith('tenancy') || facts.completion != null || parking_treatment === 'unclear';
  return row;
}

function identify(row: Document, ad: Document) {
  const text = [ad.title, ad.description, ad.purchase_description].join('\n');
  // "Top 3-Zimmer-Wohnung" praises a flat with three rooms. It does not number the unit.
  const units = [...new Set([...text.matchAll(/\btop\s*(?:nr\.?\s*)?[:.-]?\s*(\d{1,4}[a-z]?)\b(?![^\S\n]*-?[^\S\n]*zi(?:mmer|\b))/gi)].map(m => m[1]))];
  row.unit_number = ad.unit_number || (units.length === 1 ? units[0] : null);
  row.staircase = normalize([row.address, row.title, row.purchase_description ?? row.description].join(' ')
    .match(/\b(?:stiege|stg\.?|trakt|flügel)\s*[:.-]?\s*(\d+[a-z]?|[a-z])\b/i)?.[1]);
  row.building = buildingKey(row);
  row.home = unitKey(row);
  return row;
}

export const normalize = (v: unknown) => String(v ?? '').trim().toLowerCase().replace(/ß/g, 'ss').replace(/\s+/g, ' ');

function streetKey(row: Document) {
  if (row.entrance) return 'door/' + row.entrance;
  const address = normalize(row.address).replace(/^1\d{3}\s+wien[, ]+/, '');
  const street = address.match(/^([a-zäöü. -]+?\s+\d{1,3}[a-z]?(?:[-–]\d{1,3})?)(?=\s|,|\/|$)/i);
  return street && row.bezirk ? row.bezirk + '/' + street[1] : null;
}

export function buildingKey(row: Document) {
  const street = streetKey(row);
  if (street) return street;
  if (Number(row.parent_project_id) > 0) return [row.source_enum ?? row.source, row.parent_project_id].join('/');
  return null;
}

function unitKey(row: Document) {
  if (row.building && row.unit_number) {
    return row.building + '/top/' + normalize(row.unit_number) + (row.staircase ? '/stiege/' + row.staircase : '');
  }
  if (row.property_id) return 'property/' + row.property_id;
  // Do not collapse neighbours on a district pin, or identical floor plans
  // on different floors. A precise size and floor can link differently titled
  // investor and owner versions when the door number was omitted.
  const floor = normalize(row.floor ?? row.floor_level).match(/\d+|erdgeschoss|dachgeschoss/)?.[0];
  if (row.building && floor && row.rooms && row.area_m2 && !Number.isInteger(row.area_m2)) {
    return [row.building, floor, row.rooms, row.area_m2].join('/');
  }
  return titleKey(row, row.price_total) ?? String(row.url ?? row._id);
}

function titleKey(row: Document, price?: number) {
  return row.title && row.rooms && row.area_m2 && row.bezirk ? JSON.stringify([normalize(row.title),
    row.bezirk, normalize(row.address), row.rooms, row.area_m2, row.floor, price,
    ...(row.staircase || row.unit_number ? [row.staircase, normalize(row.unit_number)] : [])]) : null;
}

const exactKey = (row: Document) => unitKey({ ...row, property_id: null });

// A relisted ad can ask a different price. Without a unit number, matching it needs a precise size, and a street or
// a long headline, as in purchase_identity.py. A street with a known floor also will do. Projects reuse one headline
// for many flats, so an ad with only a round size keeps its own date.
export function relistKey(row: Document) {
  if (row.building && row.unit_number) return null;
  const floor = normalize(row.floor ?? row.floor_level);
  const precise = !Number.isInteger(row.area_m2);
  return (streetKey(row) ? precise || floor : precise && String(row.title).length >= 40)
    ? titleKey({ ...row, floor }) : null;
}

/** When ads we no longer show were first seen, by every key that identifies their home. Their prices stay out. */
export function pastSightings(ads: Document[]) {
  const first = new Map<string, number>();
  for (const ad of ads) {
    const date = earliestSeen(ad);
    const row = identify(rankingInput({ ...ad, ...advertisedFacts(ad) }), ad);
    for (const key of [exactKey(row), relistKey(row)]) {
      if (key && date) first.set(key, Math.min(date, first.get(key) ?? Infinity));
    }
  }
  return first;
}

/** Ads for one home at different prices share its earliest date. Two homes from one publisher make the match ambiguous. */
export function shareSightings<T extends { first_scraped_at?: number | null }>(
  groups: Map<string, T[]>, first: Map<string, number>, key: (ad: T) => string | null, publisher: (ad: T) => unknown, home: (ad: T) => string,
) {
  const matches = new Map<string, T[]>();
  for (const group of groups.values()) for (const ad of group) {
    const match = key(ad);
    if (!match) continue;
    if (!matches.has(match)) matches.set(match, []);
    matches.get(match)!.push(ad);
  }
  // One group may carry two different headlines. Link their dates without combining prices or offers.
  const linked = new Map(groups);
  for (const [match, copies] of matches) {
    const homes = new Map(copies.map(ad => [publisher(ad), home(ad)]));
    if (copies.some(ad => homes.get(publisher(ad)) !== home(ad))) continue;
    const related = [...new Set(copies.map(ad => linked.get(home(ad))!))].flat();
    const date = earliest(first.get(match), ...related.map(ad => ad.first_scraped_at));
    for (const ad of related) {
      linked.set(home(ad), related);
      if (date) ad.first_scraped_at = date;
    }
  }
}

const fill = ['floor', 'floor_level', 'lift_present', 'heating', 'heating_type', 'condition', 'year_built', 'balcony_terrace',
  'monthly_charges_eur', 'ruecklage_eur_month', 'hwb_value', 'energy_class', 'hwb_class_verified', 'completion', 'advertised_handover'];

// Some portals redact just the house number. Require a unique pair across
// publishers and an exact match on the distinctive headline and unit facts.
function linkStreetCopies(ads: Document[], first: Map<string, number>) {
  const candidates = new Map<string, Document[]>();
  for (const ad of ads) {
    const title = normalize(ad.title);
    if (title.length < 40 || !ad.bezirk || !ad.rooms || !ad.area_m2 || !ad.price_total) continue;
    const address = normalize(ad.address).replace(/^1\d{3}\s+wien[, ]+/, '').split(',')[0].trim();
    const street = address.match(/^([a-zäöü. -]+?)(?:\s+\d{1,3}[a-z]?(?:[-–]\d{1,3})?)?$/i)?.[1];
    if (!street || street === 'wien') continue;
    const key = JSON.stringify([ad.bezirk, street, title, ad.rooms, ad.area_m2, ad.price_total]);
    if (!candidates.has(key)) candidates.set(key, []);
    candidates.get(key)!.push(ad);
  }
  for (const pair of candidates.values()) {
    if (pair.length !== 2) continue;
    const [full, short] = pair[0].building ? pair : [pair[1], pair[0]];
    if (!full.building || short.building || !/\s\d/.test(normalize(full.address).replace(/^1\d{3}\s+wien[, ]+/, '').split(',')[0])) continue;
    const source = full.source_enum ?? full.source, other = short.source_enum ?? short.source;
    if (!source || !other || source === other || full.staircase !== short.staircase) continue;
    const level = (ad: Document) => normalize(ad.floor_level ?? ad.floor).replace(/^(\d+)\..*$/, '$1');
    if (level(full) && level(short) && level(full) !== level(short)) continue;
    if (full.unit_number && short.unit_number && normalize(full.unit_number) !== normalize(short.unit_number)) continue;
    // A withdrawn copy may be indexed only under the original street-only address.
    const relist = relistKey(short);
    short.first_scraped_at = earliest(short.first_scraped_at, first.get(exactKey(short)), relist && first.get(relist));
    short.home = full.home;
    short.building = full.building;
    short.entrance = full.entrance;
    short.address = full.address;
  }
}

const evidence = ['unknown', 'advertised_available', 'tenancy', 'fixed_term_tenancy', 'open_ended_tenancy'];

// Keep one observation per source for source-specific searches. Inherit
// missing facts from a linked copy.
export function mergeCopies(ads: Document[], first = new Map<string, number>(), detailId?: string) {
  linkStreetCopies(ads, first);
  const groups = new Map<string, Document[]>();
  const properties = new Map<string, string | null>();
  for (const ad of ads) if (ad.property_id && ad.unit_number && ad.building) {
    const key = properties.get(ad.property_id);
    // Keep the most specific known door. An omitted staircase is not a conflict.
    if (key === undefined || (key && ad.home.startsWith(key + '/stiege/'))) properties.set(ad.property_id, ad.home);
    else if (key && key !== ad.home && !key.startsWith(ad.home + '/stiege/')) properties.set(ad.property_id, null);
  }
  for (const ad of ads) {
    // Disregard a legacy property link when it spans distinct numbered doors.
    if (properties.get(ad.property_id) === null) delete ad.property_id;
    ad.home = properties.get(ad.property_id) ?? ad.home;
    // The ad text that names a staircase is gone by now, but `home` still holds it.
    const exact = ad.building && ad.unit_number ? ad.home : exactKey(ad);
    ad.first_scraped_at = earliest(ad.first_scraped_at, first.get(ad.property_id), first.get(exact));
    if (!groups.has(ad.home)) groups.set(ad.home, []);
    groups.get(ad.home)!.push(ad);
  }
  shareSightings(groups, first, relistKey, ad => ad.source_enum ?? ad.source, ad => ad.home);
  const rows: Document[] = [];
  for (const copies of groups.values()) {
    copies.sort((a, b) => Number(a.investor_only) - Number(b.investor_only) || b.processed_at - a.processed_at || String(a._id).localeCompare(String(b._id)));
    const dates = copies.map(x => x.first_scraped_at).filter(Number.isFinite);
    const linked = copies.map(({ _id, terms_revision }) => ({ _id, terms_revision }));
    const sources = new Set<string>();
    for (const row of copies) {
      const source = row.source_enum ?? row.source;
      if (sources.has(source) && row._id !== detailId) continue;
      sources.add(source);
      if (linked.length > 1) row.linked_terms = linked;
      if (dates.length) row.first_scraped_at = Math.min(...dates);
      for (const copy of copies) {
        if (copy.commission_free && !row.commission_conflict) row.commission_free = true;
        for (const key of fill) if (row[key] == null && copy[key] != null) row[key] = copy[key];
        if ((row.betriebskosten == null || row.betriebskosten_estimated) && copy.betriebskosten > 0 && !copy.betriebskosten_estimated) {
          row.betriebskosten = copy.betriebskosten;
          row.betriebskosten_estimated = false;
        }
        // The strongest disclosure wins, whichever copy is newer. Silence never clears a tenancy.
        if (evidence.indexOf(copy.possession) > evidence.indexOf(row.possession)) {
          for (const key of ['possession', 'possession_source', 'vacancy_disclosed', 'advertised_lease_end']) row[key] = copy[key];
        } else if (copy.possession === row.possession) {
          row.advertised_lease_end ??= copy.advertised_lease_end;
          row.vacancy_disclosed ??= copy.vacancy_disclosed;
        }
        if (copy.leasehold_disclosed && !row.leasehold_disclosed) {
          row.leasehold_disclosed = true;
          row.leasehold_source = copy.leasehold_source;
        }
        if (copy.restricted_use) row.restricted_use = true;
      }
      row.price_excluded ||= row.leasehold_disclosed || row.restricted_use || row.possession.endsWith('tenancy') || !!row.completion;
      rows.push(row);
    }
  }
  return rows;
}

export function distinctHomes(rows: Document[]) {
  const homes = new Map<string, Document>();
  for (const row of rows) {
    const current = homes.get(row.home);
    if (!current || (current.investor_only && !row.investor_only)) homes.set(row.home, row);
  }
  return [...homes.values()];
}
