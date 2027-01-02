import { advertisedFacts, withoutLiftClaim } from './ad-facts';
import type { Document } from 'mongodb';
import { timestamp } from './market-history';
import { isCommissionFree, hasCommissionConflict } from './commission-free';
import { mergeTenure, tenureFacts, tiedSale } from './purchase-tenure';
import { listingLocation } from './listing-location';
import { districts } from './district-names';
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
  // Nobody can buy a tied home alone, and the price of the other one is unknown.
  const parking_treatment = facts.not_a_home === tiedSale ? 'unclear' : facts.owner_price && ad.owner_parking_candidate &&
    ad.stated_package_eur === price + ad.parking_eur ? 'required_extra' : ad.parking_treatment;
  const total = parking_treatment === 'unclear' || price == null ? null :
    price + (parking_treatment === 'required_extra' ? ad.parking_eur : 0);
  const commission_free = isCommissionFree(ad);
  const commission_conflict = hasCommissionConflict(ad);
  const row = rankingInput({ ...ad, ...advertisedFacts(ad, facts.completion != null), ...facts, commission_free, commission_conflict, price_on_request: enquiry && !facts.owner_price,
    headline_price: ad.price_total ?? null, price_total: price, package_eur: total, parking_treatment,
    estimated_equity_eur: facts.owner_price && total !== ad.package_eur
      ? total && Number.isFinite(ad.estimated_down_pct) ? Math.round(total * ad.estimated_down_pct / 100) : null
      : ad.estimated_equity_eur,
    price_per_m2: price && ad.area_m2 > 0 ? price / ad.area_m2 : null,
    first_scraped_at: earliestSeen(ad), processed_at: (timestamp(ad.processed_at, Date.now() + 300000) ?? 0) / 1000 });
  identify(row, ad);
  row.price_excluded = facts.is_auction || facts.investor_only || facts.guide_price || !!facts.not_a_home || facts.restricted_use || facts.leasehold_disclosed ||
    facts.possession.endsWith('tenancy') || facts.completion != null || parking_treatment === 'unclear' || row.building_loan_eur_month > 0;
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

const streetNumber = /^([a-zäöü. -]+?\s+\d{1,3}[a-z]?(?:[-–]\d{1,3})?)(?=\s|,|\/|$)/i;
const streetFirst = (row: Document) => normalize(row.address).replace(/^1\d{3}\s+wien[, ]+/, '');

function numberedStreet(row: Document) {
  const street = streetFirst(row).match(streetNumber);
  return street && row.bezirk ? row.bezirk + '/' + street[1] : null;
}

const streetKey = (row: Document) => row.entrance ? 'door/' + row.entrance : numberedStreet(row);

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
  const street = streetKey(row);
  if (street ? !precise && !floor : !precise || String(row.title).length < 40) return null;
  // An extra lift clause doesn't change the offer. Keep the full title when the
  // remaining words wouldn't identify a relisting without a numbered street.
  const rest = withoutLiftClaim(normalize(row.title)).replace(/[.!?]+$/, '');
  const title = rest && (street || rest.length >= 40) ? rest : row.title;
  return titleKey({ ...row, title, floor });
}

const publisherOf = (row: Document) => row.source_enum ?? row.source;
const level = (row: Document) => normalize(row.floor_level ?? row.floor).replace(/^(\d+)\..*$/, '$1');

// "Bezirk 10" and "Favoriten 10" name a district, not a street.
const areaNames = new Set(['wien', 'vienna', 'bez', ...districts.flatMap(name => normalize(name).split(/[ -]/)).filter(word => word !== 'innere')]);
const namesArea = (street: string) => street.split(/[\s./-]+/).some(word => areaNames.has(word) || word.endsWith('bezirk'));

// A repost can change the price and add or drop the floor. That needs a long headline and a precise size.
function repostKey(row: Document) {
  const title = normalize(row.title);
  return title.length >= 40 && row.bezirk && row.rooms && row.area_m2 && !Number.isInteger(row.area_m2)
    ? JSON.stringify([title, row.bezirk, row.rooms, row.area_m2]) : null;
}

function addressDoor(row: Document) {
  const numbered = numberedStreet(row);
  const street = numbered && !namesArea(numbered) ? numbered : null;
  // "Beispielstraße 24/1/5, 1100 Wien" and "Beispielstraße 24, Top 5" name a door after the street number.
  const door = street && streetFirst(row).replace(streetNumber, '').replace(/(?:\b1\d{3}\s+)?\bwien\b/, '').replace(/[\s,]/g, '');
  return { street, door };
}

function candidate(row: Document, date = row.first_scraped_at) {
  const { street, door } = addressDoor(row);
  return { key: repostKey(row), publisher: publisherOf(row), date, street, door, floor: level(row), unclear: !!row.floors_unclear,
    staircase: row.staircase, unit: normalize(row.unit_number) };
}
type Candidate = ReturnType<typeof candidate>;

type Sightings = Map<string, number> & { reposts?: Map<string, Candidate[]> };

/** When ads we no longer show were first seen, by every key that identifies their home. Their prices stay out. */
export function pastSightings(ads: Document[]): Sightings {
  const first = new Map<string, number>();
  const reposts: NonNullable<Sightings['reposts']> = new Map();
  for (const ad of ads) {
    const date = earliestSeen(ad);
    const row = identify(rankingInput({ ...ad, ...advertisedFacts(ad) }), ad);
    for (const key of [exactKey(row), relistKey(row)]) {
      if (key && date) first.set(key, Math.min(date, first.get(key) ?? Infinity));
    }
    // An undated ad can still make a match ambiguous.
    const repost = candidate(row, date);
    if (repost.key) reposts.set(repost.key, [...reposts.get(repost.key) ?? [], repost]);
  }
  return Object.assign(first, { reposts });
}

// Date a current ad by the publisher's one withdrawn ad for the same flat when only one of the two states the floor.
function dateReposts(groups: Map<string, Document[]>, { reposts }: Sightings, stated: Map<Document, Candidate>) {
  const live = new Map<string, Document[]>();
  for (const [ad, { key }] of stated) if (key && reposts?.has(key)) live.set(key, [...live.get(key) ?? [], ad]);
  for (const [key, ads] of live) {
    const past = reposts!.get(key)!;
    const same = [...past, ...ads.map(ad => stated.get(ad)!)];
    // Copies linked under another headline can contradict the floor or the door.
    const all = [...past, ...ads.flatMap(ad => groups.get(ad.home)!.map(copy => stated.get(copy)!))];
    const known = (field: 'floor' | 'staircase' | 'unit' | 'door') => new Set(all.map(ad => ad[field]).filter(Boolean)).size;
    if (all.some(ad => ad.unclear) || known('floor') !== 1 || known('staircase') > 1 || known('unit') > 1 || known('door') > 1) continue;
    for (const ad of ads) {
      const now = stated.get(ad)!;
      const [old, ...others] = same.filter(other => other !== now && other.publisher === now.publisher);
      // Any other ad from this publisher can be a second flat, however it writes the address.
      if (!now.publisher || !old || others.length || !past.includes(old) || !old.floor === !now.floor) continue;
      if (!now.street || (['street', 'staircase', 'unit', 'door'] as const).some(field => old[field] !== now[field])) continue;
      ad.first_scraped_at = earliest(ad.first_scraped_at, old.date);
    }
  }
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
  // One group may carry two headlines. Share dates and disclosures while keeping each offer's price.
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
  return linked;
}

const fill = ['floor', 'floor_level', 'heating', 'heating_type', 'condition', 'year_built', 'balcony_terrace',
  'monthly_charges_eur', 'ruecklage_eur_month', 'hwb_value', 'energy_class', 'hwb_class_verified'];

// A publisher can add its ad number or a lift claim to the broker's headline.
export function headline(title: unknown, keepLift = false) {
  const text = normalize(title).replace(/(?: zu kaufen in 1\d\d0 wien)?[ -]*\bobjektnr\.? \d+$/, '');
  return (keepLift ? text : withoutLiftClaim(text)).replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}

// The same threshold as match_keys in purchase_identity.py.
const distinctive = (words: string) => words.length >= 24 && words.split(' ').length >= 4 ? words : null;
export function distinctiveHeadline(title: unknown) {
  // When the remaining words are too generic, only link identical full headlines.
  return distinctive(headline(title)) ?? distinctive(headline(title, true));
}

function streetName(row: Document) {
  const street = streetFirst(row).replace(/\b1\d{3}\b.*$/, '').split(/[,/]/)[0].replace(/\s+\d.*$/, '').trim();
  return street && !namesArea(street) ? street : null;
}

// Portals copy one ad, and some hide the house number or the whole street. Link the copies if the headline, size, rooms
// and price agree, each publisher offers one such home, and no copy names another street, door or floor.
function linkPortalCopies(ads: Document[], first: Map<string, number>) {
  const candidates = new Map<string, Document[]>();
  const homes = new Map<string, Document[]>();
  const add = (map: Map<string, Document[]>, key: string, ad: Document) => map.set(key, [...map.get(key) ?? [], ad]);
  for (const ad of ads) {
    add(homes, ad.home, ad);
    const title = distinctiveHeadline(ad.title);
    if (title && ad.bezirk && ad.rooms && ad.area_m2 && ad.price_total && publisherOf(ad))
      add(candidates, JSON.stringify([ad.bezirk, title, ad.rooms, ad.area_m2, ad.price_total]), ad);
  }
  for (const copies of candidates.values()) {
    const keys = new Set<string>(copies.map(ad => ad.home));
    const publishers = new Map(copies.map(ad => [publisherOf(ad), ad.home]));
    if (keys.size < 2 || copies.some(ad => publishers.get(publisherOf(ad)) !== ad.home)) continue;
    const linked = [...keys].flatMap(key => homes.get(key)!);
    const conflict = [streetName, streetKey, level, (ad: Document) => addressDoor(ad).door?.replace(/top|[^\p{L}\d/–-]/gu, '').replace(/^\//, ''), // "24/7" is "24, Top 7".
      (ad: Document) => ad.staircase, (ad: Document) => normalize(ad.unit_number)]
      .some(fact => new Set(linked.map(fact).filter(Boolean)).size > 1);
    if (conflict) continue;
    const detail = (ad: Document) => 8 * Number(!!streetKey(ad)) + 4 * Number(!!(ad.building && ad.unit_number)) +
      2 * Number(!!ad.building) + Number(!!streetName(ad));
    const [full] = [...linked].sort((a, b) => detail(b) - detail(a) || String(a._id).localeCompare(String(b._id)));
    for (const ad of linked) {
      if (ad.home === full.home) continue;
      // A withdrawn copy may be indexed only under this ad's own address.
      const relist = relistKey(ad);
      ad.first_scraped_at = earliest(ad.first_scraped_at, first.get(exactKey(ad)), relist && first.get(relist));
      ad.home = full.home;
      ad.building = full.building;
      ad.entrance = full.entrance;
      if (streetName(full)) ad.address = full.address;
    }
    homes.set(full.home, linked);
  }
}

// The ad with the bill says whether it contains the building loan. If it does not, compare the bill with the parts in the other ad.
function buildingLoan(row: Document, copies: Document[]): number | undefined {
  const billed = [row, ...copies].find(ad => ad.monthly_charges_eur != null);
  if (billed?.building_loan_eur_month != null) return billed.building_loan_eur_month;
  const lent = [row, ...copies].find(ad => ad.building_loan_eur_month != null);
  if (!billed || !lent) return lent?.building_loan_eur_month;
  const { betriebskosten, betriebskosten_estimated, ruecklage_eur_month, building_loan_eur_month: loan } = lent;
  const fits = betriebskosten > 0 && !betriebskosten_estimated &&
    betriebskosten + (ruecklage_eur_month ?? 0) + loan <= billed.monthly_charges_eur + 1;
  return fits ? 0 : loan;
}

/** Group the ads of each home, and find every ad related to it, including one relisted at another price. */
function linkCopies(ads: Document[], first: Sightings) {
  // Linking can lend an ad another publisher's street number. A repost must state its own.
  const stated = new Map(ads.map(ad => [ad, candidate(ad)]));
  linkPortalCopies(ads, first);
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
  dateReposts(groups, first, stated);
  return { groups, matches: shareSightings(groups, first, relistKey, publisherOf, ad => ad.home) };
}

// Read every copy's own claim before filling gaps. Yes against no stays unknown, whichever copy comes first.
function agreedLift(related: Document[]): boolean | null {
  const claims = new Set(related.map(ad => ad.lift_present).filter(claim => claim != null));
  return claims.size === 1 ? [...claims][0] : null;
}

/** The lift that all copies of each ad's home agree on, by ad ID. */
export function reconciledLifts(ads: Document[]) {
  const { groups, matches } = linkCopies(ads.map(ad => ({ ...ad })), new Map<string, number>());
  return new Map([...groups].flatMap(([home, copies]) => {
    const lift = agreedLift(matches.get(home)!);
    return copies.map(ad => [ad._id as string, lift] as const);
  }));
}

// Keep one observation per source for searches, plus the requested ad on a detail page.
type CopySelection = { detailId?: string; eligible?: (id: string) => boolean };
export function mergeCopies(ads: Document[], first: Sightings = new Map<string, number>(), { detailId, eligible }: CopySelection = {}) {
  const { groups, matches } = linkCopies(ads, first);
  const lifts = new Map([...matches].map(([home, related]) => [home, agreedLift(related)]));
  const preferred = (a: Document, b: Document) => Number(a.investor_only) - Number(b.investor_only) ||
    b.processed_at - a.processed_at || String(a._id).localeCompare(String(b._id));
  const rows: Document[] = [];
  for (const [home, copies] of groups) {
    copies.sort(preferred);
    const dates = copies.map(x => x.first_scraped_at).filter(Number.isFinite);
    // Recheck every active ad that can change this offer's move-in status.
    const related = matches.get(home)!;
    if (related !== copies) related.sort(preferred);
    const linked = related.map(({ _id, terms_revision }) => ({ _id, terms_revision }));
    const sources = new Set<string>();
    for (const row of copies) {
      const source = publisherOf(row);
      if (sources.has(source) && row._id !== detailId) continue;
      if (eligible && !eligible(row._id)) continue;
      sources.add(source);
      if (eligible) {
        // Keep the prepared ID only while it quotes the same buyer price as
        // the offer this portal would show in a live search.
        const current = copies.find(copy => publisherOf(copy) === source)!;
        if (row.price_total !== current.price_total || row.package_eur !== current.package_eur ||
          row.price_on_request !== current.price_on_request) continue;
      }
      if (linked.length > 1) row.linked_terms = linked;
      if (dates.length) row.first_scraped_at = Math.min(...dates);
      const loan = buildingLoan(row, copies);
      if (loan != null) row.building_loan_eur_month = loan;
      row.lift_present = lifts.get(home);
      for (const copy of copies) {
        if (copy.commission_free && !row.commission_conflict) row.commission_free = true;
        for (const key of fill) if (row[key] == null && copy[key] != null) row[key] = copy[key];
        if ((row.betriebskosten == null || row.betriebskosten_estimated) && copy.betriebskosten > 0 && !copy.betriebskosten_estimated) {
          row.betriebskosten = copy.betriebskosten;
          row.betriebskosten_estimated = false;
        }
      }
      for (const copy of related) mergeTenure(row, copy);
      row.price_excluded ||= row.guide_price || !!row.not_a_home || row.leasehold_disclosed || row.restricted_use || row.possession.endsWith('tenancy') || !!row.completion || row.building_loan_eur_month > 0;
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
