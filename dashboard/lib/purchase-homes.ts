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

export function earliestSeen(row: Document) {
  const values = [row.first_scraped_at, row.first_seen_at, row.processed_at,
    ...(Array.isArray(row.price_history) ? row.price_history.flatMap((p: Document) => [p?.date, p?.recorded_at]) : [])];
  const dates = values.map(v => timestamp(v, Date.now() + 300000)).filter((v): v is number => v != null);
  return dates.length ? Math.min(...dates) / 1000 : null;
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
  const text = [ad.title, ad.description, ad.purchase_description].join('\n');
  const units = [...new Set([...text.matchAll(/\btop\s*(?:nr\.?\s*)?[:.-]?\s*(\d{1,4}[a-z]?)\b/gi)].map(m => m[1]))];
  row.unit_number = ad.unit_number || (units.length === 1 ? units[0] : null);
  row.building = buildingKey(row);
  row.home = unitKey(row);
  row.price_excluded = facts.is_auction || facts.investor_only || facts.restricted_use || facts.leasehold_disclosed ||
    facts.possession.endsWith('tenancy') || facts.completion != null || parking_treatment === 'unclear';
  return row;
}

const normalize = (v: unknown) => String(v ?? '').trim().toLowerCase().replace(/ß/g, 'ss').replace(/\s+/g, ' ');

export function buildingKey(row: Document) {
  if (row.entrance) return 'door/' + row.entrance;
  const address = normalize(row.address).replace(/^1\d{3}\s+wien[, ]+/, '');
  const street = address.match(/^([a-zäöü. -]+?\s+\d{1,3}[a-z]?(?:[-–]\d{1,3})?)(?=\s|,|\/|$)/i);
  if (street && row.bezirk) return row.bezirk + '/' + street[1];
  if (Number(row.parent_project_id) > 0) return [row.source_enum ?? row.source, row.parent_project_id].join('/');
  return null;
}

function unitKey(row: Document) {
  if (row.building && row.unit_number) {
    const stair = [row.address, row.title, row.purchase_description ?? row.description].join(' ')
      .match(/\b(?:stiege|stg\.?|trakt|flügel)\s*[:.-]?\s*(\d+[a-z]?|[a-z])\b/i)?.[1];
    return row.building + '/top/' + normalize(row.unit_number) + (stair ? '/stiege/' + normalize(stair) : '');
  }
  if (row.property_id) return 'property/' + row.property_id;
  // Do not collapse neighbours on a district pin, or identical floor plans
  // on different floors. A precise size and floor can link differently titled
  // investor and owner versions when the door number was omitted.
  const floor = normalize(row.floor ?? row.floor_level).match(/\d+|erdgeschoss|dachgeschoss/)?.[0];
  if (row.building && floor && row.rooms && row.area_m2 && !Number.isInteger(row.area_m2)) {
    return [row.building, floor, row.rooms, row.area_m2].join('/');
  }
  if (row.title && row.rooms && row.area_m2 && row.bezirk) return JSON.stringify([normalize(row.title),
    row.bezirk, normalize(row.address), row.rooms, row.area_m2, row.floor, row.price_total]);
  return String(row.url ?? row._id);
}

const fill = ['floor', 'floor_level', 'lift_present', 'heating', 'heating_type', 'condition', 'year_built', 'balcony_terrace',
  'monthly_charges_eur', 'ruecklage_eur_month', 'hwb_value', 'energy_class', 'hwb_class_verified', 'completion', 'advertised_handover'];

// Keep one observation per source for source-specific searches. Inherit
// missing facts only from a linked copy. A newer disclosure wins.
export function mergeCopies(ads: Document[], first = new Map<string, number>(), detailId?: string) {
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
    ad.first_scraped_at = first.get(ad.property_id) ?? ad.first_scraped_at;
    if (!groups.has(ad.home)) groups.set(ad.home, []);
    groups.get(ad.home)!.push(ad);
  }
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
        if ((row.possession === 'unknown' && copy.possession !== 'unknown') ||
            (!row.possession.endsWith('tenancy') && copy.possession.endsWith('tenancy'))) {
          row.possession = copy.possession;
          row.possession_source = copy.possession_source;
          row.advertised_lease_end = copy.advertised_lease_end;
        }
        if (copy.leasehold_disclosed) row.leasehold_disclosed = true;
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
