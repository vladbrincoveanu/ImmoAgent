import { type Db, type Document, ObjectId } from 'mongodb';
import { livingAreaStages } from './living-area';
import { packageStages, purchaseBudget } from './purchase-package';
import { priceFacets } from './price-check';
import { coerceDateExpr } from './mongo-date';
import { buyerProfile } from './profile';
import { listingOrder, profileScoreExpression, purchaseMinimums, purchasePreferences, purchasePricePerSqmConditions, sourceStages, usualDownPayment } from './purchase-listing-query';
import { ACTIVE_LISTING_QUERY, loadListingById } from './listing-queries';
import { PHOTO_QUERY } from './listing-photo';
import { validateDistrict, validateSort } from './validators';
import { builderOfferStages, EXCLUDE_INELIGIBLE_TRANSFERS, privateTransferKey, privateTransferStages } from './coop-query';

// A live HTTP response alone doesn't confirm that the asking price is current.
// Only a fresh scrape qualifies. Older documents remain available for history.
const week = 7 * 86400;
export function currentPurchase(now = Date.now()) {
  const cutoff = now - week * 1000;
  return {
    ...ACTIVE_LISTING_QUERY,
    ...ordinarySale,
    purchase_reserved: { $ne: true },
    // Agents also mark a reserved or sold home only in the headline.
    title: { $not: /^\W*(?:reserviert|verkauft(?!\s+wird)|sold)\b/i },
    $or: [
      { processed_at: { $gte: cutoff / 1000, $lte: now / 1000 + 300 } },
      { processed_at: { $gte: cutoff, $lte: now + 300000 } },
      { processed_at: { $gte: new Date(cutoff), $lte: new Date(now + 300000) } },
    ],
  };
}

// Older imports can lack either source field. Check the original host too.
// The scope comes from the authenticated key and is never part of a tool schema.
const derStandard = /^\s*der[\s_-]*standard(?:\.at)?\s*$/i;
export const restricted = { $nor: [
  { source_enum: derStandard }, { source: derStandard }, { coop_source: derStandard },
  { url: /^\s*(?:https?:\/\/|\/\/)?(?:[\w-]+\.)*derstandard\.at\.?(?=[:/?#]|$)/i },
] };

// The two syndicators publish auction estimates even under ordinary sale titles.
export const ordinarySale = {
  is_genossenschaft: { $ne: true }, coop_kind: { $ne: 'private_transfer' },
  $nor: [
    ...restricted.$nor,
    { url: /\/expose\/(123zwangsversteigerung|asyndrom)\//i },
    { title: /\b(?:zwangs)?versteigerung(?:sobjekt)?\b|\bbieterverfahren\b|\bversteigerungstermin\b/i },
    { description: /\bgeringstes gebot\b/i }, { purchase_description: /\bgeringstes gebot\b/i },
  ],
};

// History follows individual sale ads, including withdrawn and relisted ones.
export const marketSaleAd = {
  ...ordinarySale, coop_source: { $ne: 'bautraeger_direct' },
  url: { $not: /\/mietwohnungen\/|\/neubauprojekt\//i },
};

// A transient HEAD failure says nothing about availability. A withdrawn
// Dibeo ad can redirect to a directory with a successful HTTP response.
export function sourceAvailable(response: Pick<Response, 'url' | 'status'>, requested?: string): boolean | null {
  if (response.status === 404 || response.status === 410) return requested && response.url !== requested ? null : false;
  if (response.status !== 200) return null;
  const url = new URL(response.url);
  if (['www.dibeo.at', 'dibeo.at'].includes(url.hostname) && url.searchParams.has('entityRemoved', '1')) return false;
  if (requested && url.href !== requested) {
    const source = new URL(requested);
    const id = source.pathname.match(/-(\d+)\/?$/)?.[1];
    const willhaben = ['www.willhaben.at', 'willhaben.at'];
    if (id && willhaben.includes(source.hostname) && willhaben.includes(url.hostname)
        && url.pathname.startsWith('/iad/') && url.searchParams.getAll('fromExpiredAdId').join() === id) return false;
    if (url.hostname !== source.hostname || url.pathname !== source.pathname) return null;
  }
  return true;
}

// Keep existing co-op detail views available through the shared ID routes.
export function currentListing() {
  return {
    ...EXCLUDE_INELIGIBLE_TRANSFERS,
    $or: [currentPurchase(), { ...ACTIVE_LISTING_QUERY, is_genossenschaft: true },
      { ...ACTIVE_LISTING_QUERY, coop_kind: 'private_transfer' }],
  };
}

export { livingAreaStages };

// Check the fields that can change the buyer price or eligibility, even when
// a rescrape keeps the headline price. Return a compact revision, never ad text.
const terms = {
  price: '$price_total', request: '$price_on_request', title: '$title', text: '$description',
  body: '$purchase_description', features: '$special_features', available: '$available_from',
  tenancy: '$availability_status', leasehold: '$leasehold', ownership: '$ownership',
  commission: '$maklerprovision_pct', feeFree: '$is_provisionsfrei',
  address: '$address', unit: '$unit_number', property: '$property_id', district: '$bezirk',
  area: '$area_m2', parking: '$compulsory_parking_eur', included: '$parking_included',
};
export const termsRevision = { $toString: { $toHashedIndexKey: terms } };

// An isolated lift statement can change without changing the sale. Keep all other
// prose in the terms check, and the complete original text in copyRevision below.
const lift = '(?:personen)?(?:lift|aufzug)';
const withOrWithout = String.raw`(?:kein(?:en)?|ohne|mit(?: dem| einem)?)\s+${lift}(?:\s+vorhanden)?`;
const liftStatus = String.raw`${lift}\s*(?:(?:ist\s+)?(?:nicht\s+)?(?:vorhanden|verfügbar)(?:\s*(?::\s*)?(?:ja|nein))?|:\s*(?:ja|nein)|nein)`;
const liftStatement = new RegExp(String.raw`(?:^|(?<=[.!?;|\n]))[ \t]*(?:${withOrWithout}|${liftStatus})[ \t]*(?:[.!?;|](?:[ \t]*\r?\n)?|\r?\n|$)`, 'i');
const saleText = (field: string) => ({ $cond: [
  { $eq: [{ $type: field }, 'string'] },
  { $trim: { input: { $reduce: {
    input: { $regexFindAll: { input: field, regex: liftStatement } }, initialValue: field,
    in: { $replaceOne: { input: '$$value', find: '$$this.match', replacement: '' } },
  } } } },
  { $ifNull: [field, ''] },
] });
// Run packageStages on the original text first. Even a lift line can interrupt
// a parking clause or replace the description that supplied the package price.
export const rankingRevision = { $toString: { $toHashedIndexKey: {
  ...terms, text: saleText(terms.text), body: saleText(terms.body),
  package: '$package_eur', space: '$parking_eur', treatment: '$parking_treatment',
  stated: '$stated_package_eur', ownerParking: '$owner_parking_candidate',
} } };

// Everything that decides which copies link and what each says about a lift. Unlike a change of terms, a change here
// does not withhold a home. The hash drops decimals, so hash measurements as text.
const exact = (field: string) => ({ $convert: { input: '$' + field, to: 'string', onNull: null, onError: null } });
export const copyRevision = { $toString: { $toHashedIndexKey: { ...terms, lift: '$lift_present', source: '$source', portal: '$source_enum',
  floor: ['$floor', exact('floor')], level: ['$floor_level', exact('floor_level')], rooms: exact('rooms'), project: '$parent_project_id',
  price: exact('price_total'), area: exact('area_m2'), outside: exact('free_area_m2'), living: exact('purchase_area.living_m2'),
  weighted: exact('purchase_area.weighted_m2'), lat: exact('coordinates.lat'), lon: exact('coordinates.lon'), pin: '$coordinate_source' } } };

// Preserve saved detail IDs while showing the same terms as the transfer feed.
export async function currentListingById(db: Db, _id: ObjectId) {
  const homes = db.collection('listings');
  // A sibling may have confirmed a reservation's release. Check the URL here
  // and resolve the ad's availability across all its slugs below.
  const row = await homes.aggregate([
    { $match: { _id, $or: [currentListing(), { ...ACTIVE_LISTING_QUERY, coop_kind: 'private_transfer' }] } },
    ...packageStages(), { $set: { terms_revision: rankingRevision } }, ...livingAreaStages,
  ]).next();
  if (row?.is_genossenschaft || row?.coop_kind === 'private_transfer') {
    for (const field of ['package_eur', 'parking_eur', 'parking_treatment', 'stated_package_eur']) delete row[field];
  }
  if (row?.coop_kind !== 'private_transfer') return row;
  const terms = await homes.aggregate(privateTransferStages(true)).match({ _id })
    .project({ monthly_rent_eur: 1, own_funds: 1, contribution_estimate_eur: 1, original_contribution_eur: 1,
      comparable_contribution: 1, abloese_eur: 1, transfer_status: 1, transfer_checked_at: 1 }).next();
  return terms && Object.assign(row, terms);
}

// Resolve up to 20 visits together. Identity survives a reservation or expiry,
// but only the same IDs eligible for the detail page can supply a link.
export async function historyListings(db: Db, ids: string[]) {
  const listings = new Map<string, { label: string | null; aliases: string[] }>();
  if (!ids.length) return listings;
  const homes = db.collection('listings');
  const rows = await homes.find({
    _id: { $in: ids.map(id => new ObjectId(id)) }, $or: [currentListing(), { coop_kind: 'private_transfer' }],
  }, { projection: { title: 1, bezirk: 1, coop_kind: 1 } }).toArray();
  const transfers = rows.filter(row => row.coop_kind === 'private_transfer').map(row => row._id);
  const [state] = transfers.length ? await homes.aggregate<{
    groups: { aliases: string[] }[]; active: { _id: ObjectId }[];
  }>([
    { $match: { coop_kind: 'private_transfer' } },
    { $facet: {
      groups: [
        { $group: { _id: privateTransferKey(), aliases: { $push: { $toString: '$_id' } } } },
        { $match: { aliases: { $in: ids } } },
      ],
      active: [...privateTransferStages(true), { $match: { _id: { $in: transfers } } }, { $project: { _id: 1 } }],
    } },
  ]).toArray() : [];
  for (const row of rows) {
    const id = String(row._id);
    const aliases = state?.groups.find(g => g.aliases.includes(id))?.aliases ?? [id];
    const active = row.coop_kind !== 'private_transfer' || state?.active.some(t => t._id.equals(row._id));
    listings.set(id, { label: active ? row.title || 'Apartment in ' + row.bezirk : null, aliases });
  }
  return listings;
}

// Another publisher's ad can represent the same home later, so mark every linked ad.
export async function historyMarks(db: Db, recent: { id: string; shared_at?: Date }[]) {
  const marks: Record<string, 'viewed' | 'shared'> = {};
  if (!recent.length) return marks;
  const homes = db.collection('listings');
  const fields = { projection: { property_id: 1 } };
  const opened = await homes.find({ _id: { $in: recent.map(view => new ObjectId(view.id)) }, property_id: { $type: 'string' } }, fields).toArray();
  const linked = opened.length
    ? await homes.find({ property_id: { $in: opened.map(row => row.property_id) } }, fields).toArray() : [];
  const properties = new Map(opened.map(row => [String(row._id), row.property_id]));
  for (const { id, shared_at } of recent) {
    const property = properties.get(id);
    const ads = property ? linked.filter(row => row.property_id === property).map(row => String(row._id)) : [];
    for (const ad of [id, ...ads]) if (shared_at || !marks[ad]) marks[ad] = shared_at ? 'shared' : 'viewed';
  }
  return marks;
}

export function sourcedWalk(max = 120) {
  return {
    ubahn_walk_source: 'listing',
    ubahn_walk_minutes: { $gt: 0, $lte: max },
  };
}

// The same rule inside a $group. Comparisons here order types as well as values,
// so text sorts above 120 and a missing value below 0.
export const sourcedWalkMinutes = { $cond: [{ $and: [
  { $eq: ['$ubahn_walk_source', 'listing'] },
  { $gt: ['$ubahn_walk_minutes', 0] }, { $lte: ['$ubahn_walk_minutes', 120] },
] }, '$ubahn_walk_minutes', null] };

export function walkMinutes(row: Document): number | null {
  const minutes = row.ubahn_walk_minutes;
  return row.ubahn_walk_source === 'listing' && typeof minutes === 'number'
    && minutes > 0 && minutes <= 120 ? minutes : null;
}

// A numbered unit at a specific address can be repriced. Otherwise require
// matching price as well as title, district, area, rooms, floor and address.
// With incomplete evidence fall back to URL identity. Never delete source rows.
export function purchaseStages(match: Document, historical = false, excludeId?: ObjectId): Document[] {
  return groupedPurchases(match, { historical, excludeId });
}

const onRequest = { price_total: null, price_on_request: true };

// Only list and map searches can opt in. A missing price cannot satisfy a budget or a discount.
export function purchaseInventoryStages(params: URLSearchParams, filter: Document = {}, window?: PurchaseWindow): Document[] {
  const priced = purchasePricePerSqmConditions();
  const include = params.get('include_price_on_request') === 'true'
    && !Number(params.get('max_price')) && !params.get('max_equity') && !Number(params.get('below_avg_pct'));
  const price = include ? [{ $or: [{ $and: priced }, onRequest] }] : priced;
  return groupedPurchases({ ...filter, $and: [...(filter.$and ?? []), ...price] }, { search: true, ...(window && { candidates: candidateStages(params, window) }) });
}

export type PurchaseWindow = { size: number; focus?: string | null; match?: Document[] };

// Order the grouped homes by fields read during the scan, then load and parse only the first few.
// Parking can still change a price and the ad text can still exclude a home, so ask for spares.
function candidateStages(params: URLSearchParams, { size, focus, match = [] }: PurchaseWindow) {
  const max = Number(params.get('max_price'));
  const { package_eur, ...order } = listingOrder(params);
  const minimums = purchaseMinimums(params);
  return {
    fields: {
      id: '$_id', bezirk: '$bezirk', price_total: '$price_total', area_m2: '$area_m2', rooms: '$rooms', year_built: '$year_built',
      processed_at: '$processed_at', first_scraped_at: '$first_scraped_at', score: profileScoreExpression(buyerProfile(params.get('profile')).key),
      _unpriced: { $eq: [{ $ifNull: ['$price_total', null] }, null] },
      _focused: focus ? { $eq: ['$_id', new ObjectId(focus)] } : { $literal: false },
    },
    stages: [
      { $replaceWith: '$listingId' },
      { $match: { $and: [{}, ...match, ...minimums, ...(max > 0 ? [{ price_total: { $lte: max } }] : [])] } },
      { $sort: { _focused: -1, ...order, ...(package_eur && { price_total: package_eur }), id: 1 } },
      { $limit: size },
      ...loadListingById('id'),
    ] as Document[],
  };
}

export function purchaseSearchStages(params: URLSearchParams, filter: Document = {}, deferPackage = false, window?: PurchaseWindow): Document[] {
  const stages = purchaseInventoryStages(params, filter, window);
  if (!deferPackage) stages.push(...packageStages());
  if (validateSort(params.get('sort')) === 'score_desc') {
    stages.push({ $set: { score: profileScoreExpression(buyerProfile(params.get('profile')).key) } });
  }
  // Missing numeric prices sort first in Mongo. Keep them last and treat legacy and new priced ads alike.
  if (params.get('sort') === 'price_asc') {
    stages.push({ $set: { _unpriced: { $eq: ['$package_eur', null] } } });
  }
  return stages;
}

// Full-page links and the map use the same eligibility rules. Builder rent
// is monthly, so only purchases pass through the sale price per m² checks.
export function mapSearchStages(params: URLSearchParams, window?: PurchaseWindow): Document[] {
  const coop = params.get('genossenschaft') === 'true';
  const filter: Document = { $and: [
    { title: { $nin: [null, ''] } },
    ...(coop ? [{ price_total: { $gt: 0 } }, ...purchaseMinimums(params)] : [PHOTO_QUERY, ...purchasePreferences(params),
      ...(params.get('unfinanceable') === 'false' ? [usualDownPayment] : [])]),
  ] };
  const district = validateDistrict(params.get('district'));
  if (district) filter.bezirk = district;
  const maxPrice = Number(params.get('max_price'));
  if (Number.isFinite(maxPrice) && maxPrice > 0) filter.price_total = { $lte: maxPrice };
  return coop ? [...builderOfferStages(), { $match: filter }] : [...sourceStages(params), ...purchaseSearchStages(params, filter, false, window), ...purchaseBudget(params)];
}

function groupedPurchases(match: Document, { historical, excludeId, search, candidates }: {
  historical?: boolean; excludeId?: ObjectId; search?: boolean; candidates?: ReturnType<typeof candidateStages>;
}): Document[] {
  const text = (field: string) => ({ $toLower: { $trim: { input: { $convert: {
    input: '$' + field, to: 'string', onNull: '', onError: '',
  } } } } });
  const title = text('title');
  const address = text('address');
  const unit = text('unit_number');
  const identified = { $and: [{ $ne: [unit, ''] }, { $ne: [address, ''] }] };
  const enough = { $and: [{ $ne: [title, ''] }, '$bezirk', '$rooms', '$area_m2'] };
  return [
    { $match: historical ? { $and: [ordinarySale, match] } : {
      ...currentPurchase(), area_m2: { $gt: 0 },
      ...(!search && { price_total: { $gt: 0 } }),
      ...(match.bezirk && { bezirk: match.bezirk }),
    } },
    // Keep an explicit enquiry until grouping so an older ask cannot reappear under a budget.
    ...(search ? [{ $match: { $or: [{ price_total: { $gt: 0 } }, onRequest] } }] : []),
    // A routine price confirmation must not change which publisher represents the home.
    { $set: { _observed: coerceDateExpr({ $ifNull: ['$processed_at', null] }) } },
    { $group: {
      _id: { $ifNull: ['$property_id', { $cond: [enough, {
        title, address, unit, district: '$bezirk', rooms: '$rooms', floor: { $ifNull: ['$floor', null] },
        area: '$area_m2', price: { $cond: [identified, null, '$price_total'] },
      }, { $ifNull: ['$url', '$_id'] }] }] },
      // Holding a full listing per home exceeds MongoDB's group memory limit citywide.
      listingId: { $top: { sortBy: { _observed: -1, source_enum: 1, price_checked_at: -1, _id: -1 },
        output: candidates?.fields ?? '$_id' } },
      ...(excludeId && { containsSubject: { $max: { $eq: ['$_id', excludeId] } } }),
    } },
    ...(excludeId ? [{ $match: { containsSubject: false } }] : []),
    ...(candidates?.stages ?? loadListingById('listingId')),
    // Apply budget and walk filters to the latest observation only.
    ...(historical ? [] : [...livingAreaStages, { $match: match }]),
  ];
}

export function districtPriceStages(districts: string[], checkPrices = false): Document[] {
  return [
    ...groupedPurchases({ bezirk: { $in: districts }, $and: purchasePricePerSqmConditions() }, { search: true }),
    checkPrices ? { $facet: priceFacets } : { $group: { _id: '$bezirk', avg_m2: { $avg: { $divide: ['$price_total', '$area_m2'] } } } },
  ];
}
