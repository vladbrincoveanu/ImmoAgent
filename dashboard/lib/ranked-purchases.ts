import requestPatterns from '../data/price-on-request.json';
import { createHash } from 'node:crypto';
import { ObjectId, type Db, type Document, type WithId } from 'mongodb';
import { listingLocation } from './listing-location';
import { validateDistrict, validateMinScore } from './validators';
import { areaPreference, purchaseScorer, total, type RankingPreferences } from './purchase-ranking';
import { currentPurchase, livingAreaStages, purchaseInventoryStages, purchaseSearchStages } from './purchase-quality';
import { listingOrder, purchasePricePerSqmConditions, sourceStages } from './purchase-listing-query';
import { packageStages } from './purchase-package';
import { commissionFreeExpression } from './commission-free';
import { districts, rankingMarket, UNKNOWN_DISTRICT, warmRankingMarkets } from './ranking-snapshot';
import { indefinitelyRented, leasedLand } from './tenure-patterns';
import { priceCheck, priceProject, type PriceContext } from './price-check';
import type { DistrictPrices } from './market-history';

// Keep photos and price histories out of the market. The original ad text supplies tenure disclosures.
const fields = ('unit_number url description purchase_description special_features available_from ' +
  'property_id title address bezirk parent_project_id source_enum source price_total price_on_request area_m2 ' +
  'rooms property_type floor floor_level year_built condition building_condition balcony_terrace free_area_m2 garden lift_present ' +
  'availability_status ownership leasehold required_work_eur work_required parking_included compulsory_parking_eur ' +
  'sonderumlage_risk unresolved_costs environmental_evidence coordinates coordinate_source processed_at _unpriced').split(' ');
const projection = { ...Object.fromEntries(fields.map(field => [field, 1])), project: priceProject };
const resultFields = ('package_eur parking_eur parking_treatment stated_package_eur ' +
  'image_url minio_image_path price_history first_scraped_at url_is_valid scores scores_version ' +
  'estimated_down_pct estimated_down_pct_kimv estimated_equity_eur bank_score_confidence ubahn_walk_source ' +
  'ubahn_walk_minutes energy_class hwb_value hwb_class_verified maklerprovision_pct is_provisionsfrei').split(' ');
const resultProjection = { ...projection, ...Object.fromEntries(resultFields.map(field => [field, 1])) };
// Production MongoDB sends about 95 KB/s per connection, so whole ads cost more time than the search itself.
export const listingProjection = { $project: { ...resultProjection, project: '$$REMOVE',
  score: 1, landmark_hint: 1, is_genossenschaft: 1, coop_kind: 1 } };

// Use the report's complete terms. Short codes like NA also occur within Donaustadt.
const requestMarker = new RegExp(String.raw`(?<![\p{L}\p{N}_])(?:` +
  requestPatterns.join('|').replaceAll(' ', '\\s+') + String.raw`)(?![\p{L}\p{N}_])`, 'iu');

// Keep placeholder prices out of the database-paged results and averages too.
// Explicit opt-ins with a null price already passed the search's budget gates.
const excludePlaceholderPrices = { $match: { $or: [
  { price_total: null },
  { $nor: [{ price_on_request: true }, { title: requestMarker }, { description: requestMarker }, { special_features: requestMarker }] },
] } };

export function rankingInput(ad: Document, address?: string): Document {
  const bezirk = validateDistrict(String(ad.bezirk ?? ''));
  // A headline may contradict an address but cannot supply a missing house number.
  const explicit = address ?? ad.address;
  const property = listingLocation({ address: explicit, bezirk });
  const pin = !address && property.coordinate_source === 'exact' && ad.title
    ? listingLocation({ ...ad, bezirk }) : property;
  const point = pin.coordinate_source === 'exact' && pin.coordinates;
  const price_on_request = ad.price_on_request === true || [ad.title, ad.description, ad.special_features]
    .flat().some(text => typeof text === 'string' && requestMarker.test(text));
  return { ...ad, bezirk, price_on_request, entrance: point ? [point.lat, point.lon].map(n => n.toFixed(6)).join(',') : null };
}

// Legacy rows can store 2, "02" or a padded postcode for the same district.
export function districtStages(postcode: string | null) {
  if (!postcode) return [];
  const n = Number(postcode.slice(1, 3));
  const alias = new RegExp(`^\\s*(?:${postcode}|${n}|${postcode.slice(1, 3)})\\s*$`);
  return [{ $match: { bezirk: { $in: [Number(postcode), n, alias] } } }];
}

// Group and compare the same districts as rankingInput, including numeric aliases.
export const normalizeDistrict = { $set: { bezirk: { $let: {
  vars: { code: { $trim: { input: { $convert: { input: '$bezirk', to: 'string', onNull: '', onError: '' } } } } },
  in: { $switch: { branches: [
    { case: { $regexMatch: { input: '$$code', regex: /^1(?:0[1-9]|1\d|2[0-3])0$/ } }, then: '$$code' },
    { case: { $regexMatch: { input: '$$code', regex: /^(?:0?[1-9]|1\d|2[0-3])$/ } },
      then: { $toString: { $add: [1000, { $multiply: [10, { $toInt: '$$code' }] }] } } },
  ], default: null } },
} } } };
export const standardScoreStages = [excludePlaceholderPrices, normalizeDistrict];

export function missedDeadline(error: unknown) {
  return error instanceof DOMException && error.name === 'TimeoutError' ||
    error instanceof Error && error.name === 'MongoOperationTimeoutError';
}

// After a search misses its deadline, do not make the next buyer wait for the same outcome.
// shortcut: remembered per server process, move it to the database if cold starts keep paying for it.
const slowUntil = new Map<string, number>();
export const recentlySlow = (search: string) => (slowUntil.get(search) ?? 0) > Date.now();
export const rememberSlow = (search: string) => { slowUntil.set(search, Date.now() + 5 * 60_000); };

// A getMore can keep reading a whole batch after cancellation. Bound the
// transfer as well as the wait, so a slow market read cannot block browsing.
const batchSize = 128;
export async function withRankingDeadline<T>(read: (signal: AbortSignal) => Promise<T>) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 5_000);
  const expired = new Promise<undefined>(resolve =>
    controller.signal.addEventListener('abort', () => resolve(undefined), { once: true }));
  try {
    return await Promise.race([read(controller.signal), expired]);
  } catch (error) {
    if (missedDeadline(error)) return undefined;
    throw error;
  } finally {
    clearTimeout(timer);
    controller.abort();
  }
}

async function marketRows(db: Db, districtMatch: Document[], signal: AbortSignal) {
  return db.collection('listings').aggregate([...districtMatch,
    ...purchaseInventoryStages(new URLSearchParams()), { $project: projection }], { signal, batchSize }).toArray();
}

// The scorer only reads ad text for these disclosures, and few ads contain one.
// Leave out the rest: text is most of the market's size.
const disclosures = [indefinitelyRented, leasedLand, requestMarker];
const disclosed = (field: string) => ({ $cond: [
  { $and: [{ $eq: [{ $type: '$' + field }, 'string'] },
    { $or: disclosures.map(regex => ({ $regexMatch: { input: '$' + field, regex } })) }] },
  '$' + field, '$$REMOVE',
] });
const marketProjection = { ...Object.fromEntries(Object.entries(projection).filter(([field]) => field !== 'url')),
  commission_free: commissionFreeExpression(),
  description: disclosed('description'), purchase_description: disclosed('purchase_description') };

async function loadMarket(db: Db, district: string, signal: AbortSignal) {
  const match = district === UNKNOWN_DISTRICT
    ? [{ $match: { $nor: districts.flatMap(d => districtStages(d === UNKNOWN_DISTRICT ? null : d).map(s => s.$match)) } }]
    : districtStages(district);
  const ads = await db.collection('listings').aggregate([...match, ...purchaseInventoryStages(new URLSearchParams()),
    { $project: marketProjection }], { signal, batchSize: 1000 }).toArray();
  const homes = ads.map(ad => ({ ...rankingInput(ad), _id: String(ad._id), processed_at: Number(ad.processed_at) } as Document));
  const rows = homes.map(home => Object.fromEntries(Object.entries(home).filter(([field, value]) => value != null && field !== 'project')));
  return { rows, prices: marketPrices(homes) };
}

export const warmRankings = (db: Db) => warmRankingMarkets(db, loadMarket);

// Use the very same observations for the ranking, discount filter and project
// warnings. A second query could pick up a newer price while ranking is in flight.
function marketPrices(market: Document[]): PriceContext {
  const districts = new Map<string, Document[]>();
  const groups = new Map<string, Document[]>();
  for (const ad of market) {
    if (ad.price_on_request || !ad.bezirk || !(ad.price_total > 0)) continue;
    if (!districts.has(ad.bezirk)) districts.set(ad.bezirk, []);
    districts.get(ad.bezirk)!.push(ad);
    if (!ad.project) continue;
    const key = JSON.stringify([ad.bezirk, ad.project, ad.price_total]);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key)!.push(ad);
  }
  const zones = [...districts].map(([_id, ads]) => {
    const n = ads.length;
    const rates = ads.map(x => x.price_total / x.area_m2).sort((a, b) => a - b);
    const median_m2 = (rates[Math.floor((n - 1) / 2)] + rates[Math.floor(n / 2)]) / 2;
    return { _id, n, median_m2, avg_m2: rates.reduce((sum, rate) => sum + rate, 0) / n };
  });
  const projects = [...groups.values()].flatMap(ads => {
    const sizes = ads.map(x => x.area_m2);
    return Math.max(...sizes) >= Math.min(...sizes) * 1.05 ? [{ ids: ads.map(x => x._id) }] : [];
  });
  return { zones, projects };
}

/** The current median asking price per m² in each district, free for every visitor. The prepared
 * markets answer at once. The full market report can take longer than a page may wait. */
export async function districtMedians(db: Db): Promise<DistrictPrices | undefined> {
  const names = districts.filter(name => name !== UNKNOWN_DISTRICT);
  const markets = await withRankingDeadline(signal =>
    Promise.all(names.map(name => rankingMarket(db, name, loadMarket, signal))));
  if (!markets?.every(market => market)) return undefined;
  return names.map((id, i) => {
    const zone = markets[i]!.prices.zones?.find(zone => zone._id === id);
    return { id, live: { n: zone?.n ?? 0, median: zone?.median_m2 ?? null } };
  });
}

/** Whether this ad's price needs checking, by the same rules as the list. */
export async function listingPriceWarning(db: Db, row: Document) {
  const ad = rankingInput(row);
  const market = await withRankingDeadline(signal => rankingMarket(db, ad.bezirk ?? UNKNOWN_DISTRICT, loadMarket, signal));
  return market && priceCheck(market.prices)(ad).price_warning;
}

export async function listingRanking(db: Db, row: Document, preferences: RankingPreferences = {}) {
  const ad = rankingInput(row, preferences.addresses?.[String(row._id)]);
  const market = await withRankingDeadline(signal => rankingMarket(db, ad.bezirk ?? UNKNOWN_DISTRICT, loadMarket, signal));
  return market && purchaseScorer(market.rows, preferences)(ad);
}

// A website filter can pick another ad for the same home, and enquiries have no market price.
// Neither is in the shared snapshot.
export const ranksLive = (params: URLSearchParams) =>
  sourceStages(params).length > 0 || params.get('include_price_on_request') === 'true';

export async function rankedPurchases(db: Db, params: URLSearchParams, selection: Document[],
  preferences: RankingPreferences, offset: number, limit: number, signal: AbortSignal) {
  if (ranksLive(params)) {
    return liveRankedPurchases(db, params, selection, preferences, offset, limit, signal);
  }
  const district = validateDistrict(params.get('district'));
  const markets = (await Promise.all((district ? [district] : districts).map(async name => {
    const market = await rankingMarket(db, name, loadMarket, signal);
    return market && { name, ...market };
  }))).filter(market => market !== undefined);
  signal.throwIfAborted();
  // A partial market would silently leave out whole districts.
  if (markets.length < (district ? 1 : districts.length)) return undefined;
  const context: PriceContext = { zones: markets.flatMap(m => m.prices.zones ?? []), projects: markets.flatMap(m => m.prices.projects ?? []) };
  const check = priceCheck(context);
  const minimum = validateMinScore(params.get('min_score'));
  const below = Math.min(100, Number(params.get('below_avg_pct')));
  const commissionFree = params.get('commission_free') === 'true';
  const candidates = markets.flatMap(({ name, rows, scores }) => {
    const rescore = purchaseScorerOnce(rows, preferences);
    return rows.flatMap((row, i) => {
      const address = preferences.addresses?.[row._id];
      const { base, graetzl } = scores[i];
      const score = address ? rescore(rankingInput(row, address)).score
        : total(base + (areaPreference(preferences, name, graetzl).preference ?? 0));
      if (row.price_on_request || score < minimum || commissionFree && !row.commission_free) return [];
      if (below > 0 && (check(row).price_vs_avg_pct ?? Infinity) > -below) return [];
      return [{ id: row._id as string, name, score, price: row.price_total as number, seen: row.processed_at as number }];
    });
  });
  const order = listingOrder(params);
  if (order.score) candidates.sort((a, b) => b.score - a.score || b.seen - a.seen || a.id.localeCompare(b.id));

  // Check the buyer's filters against the current ads. Read only IDs first, then download this page.
  const listings = db.collection('listings');
  // Reading sizes and parking terms from every ad takes seconds citywide. The market
  // passed the same price checks, so only do it where the search or page uses the result.
  const area = !!Number(params.get('min_area')) || !!order.area_m2;
  const [filter, ...budget] = selection;
  const eligible = (homes: { id: string }[], facts = { area, parking: !!order.package_eur || !!budget.length }) => [
    { $match: { _id: { $in: homes.map(home => new ObjectId(home.id)) } } },
    { $match: { ...currentPurchase(), area_m2: { $gt: 0 } } },
    ...(facts.area ? livingAreaStages : []), { $match: { $and: purchasePricePerSqmConditions() } },
    filter, ...(facts.parking ? packageStages() : []), ...budget,
  ];
  // One pass finds the matches, their number and their order. Split it, because the limit is per connection.
  const field = Object.keys(order).find(key => key !== '_unpriced')!;
  // Twelve connections and bare IDs were faster in production than six and wrapped IDs.
  const size = Math.ceil(candidates.length / 12);
  const load = async (ids: string[]) => (await Promise.all(Array.from({ length: Math.min(ids.length, 12) }, (_, i) =>
    listings.aggregate<WithId<Document>>([
      ...eligible(ids.filter((_, j) => j % 12 === i).map(id => ({ id })), { area: true, parking: true }),
      { $project: resultProjection }], { signal }).toArray()))).flat();
  // The citywide check takes a second, and most candidates pass it. Download the likely page meanwhile.
  const likely = order.score && !district ? candidates.slice(offset, offset + limit).map(home => home.id) : [];
  const [early, ...parts] = await Promise.all([load(likely), ...Array.from({ length: size && 12 }, (_, i) =>
    listings.aggregate<{ ids: ObjectId[]; by: (number | Date | null)[] }>([
      ...eligible(candidates.slice(i * size, (i + 1) * size)),
      { $group: { _id: null, ids: { $push: '$_id' }, by: { $push: order.score ? '$$REMOVE' : { $ifNull: ['$' + field, null] } } } },
    ], { signal }).toArray())]);
  const found = new Map(parts.flat().flatMap(part => part.ids.map((id, i) => [String(id), part.by[i]] as const)));
  const matches = candidates.filter(home => found.has(home.id));
  if (!order.score) {
    // Ads whose total price is unclear come last, as in the standard list.
    const by = (home: { id: string }) => found.get(home.id) == null ? Infinity : Number(found.get(home.id)) * order[field];
    matches.sort((a, b) => (by(a) === by(b) ? 0 : by(a) - by(b)) || a.id.localeCompare(b.id));
  }
  // A cached first page must never be extended with a different ranking.
  const revision = createHash('sha256').update(JSON.stringify([context.zones,
    matches.map(home => [home.id, home.score, home.price, found.get(home.id)])])).digest('hex');
  const page = matches.slice(offset, offset + limit).map(home => home.id);
  const loaded = [...early, ...await load(page.filter(id => !likely.includes(id)))];
  signal.throwIfAborted();
  const byId = new Map(loaded.map(row => [String(row._id), { row, ad: rankingInput(row) }]));
  const scorers = new Map(markets.map(({ name, rows }) => [name,
    purchaseScorerOnce(rows.map(row => byId.get(row._id)?.ad ?? row), preferences)]));
  const names = new Map(candidates.map(home => [home.id, home.name]));
  const rows: WithId<Document>[] = page.flatMap(id => {
    const live = byId.get(id);
    if (!live) return [];
    const address = preferences.addresses?.[id];
    const ranking = scorers.get(names.get(id)!)!(address ? rankingInput(live.row, address) : live.ad);
    return [{ ...live.row, bezirk: ranking.district, ranking }];
  });
  return { ...context, rows, revision, count: [{ n: matches.length }] };
}

// Describing a whole district takes longer than scoring a home. Skip districts this page doesn't need.
function purchaseScorerOnce(rows: Document[], preferences: RankingPreferences) {
  let score: ReturnType<typeof purchaseScorer> | undefined;
  return (ad: Document) => (score ??= purchaseScorer(rows, preferences))(ad);
}

async function liveRankedPurchases(db: Db, params: URLSearchParams, selection: Document[],
  preferences: RankingPreferences, offset: number, limit: number, signal: AbortSignal) {
  const districtMatch = districtStages(validateDistrict(params.get('district')));
  const sources = sourceStages(params);
  const listings = db.collection('listings');
  const order = listingOrder(params);
  const minimum = validateMinScore(params.get('min_score'));
  const below = Math.min(100, Number(params.get('below_avg_pct')));
  // Keep the observation that passed the buyer's filters and sort. A scraper
  // may reprice the same ID between the market read and the candidate read.
  const [inventory, observations] = await Promise.all([
    marketRows(db, districtMatch, signal),
    listings.aggregate<WithId<Document>>([
      ...districtMatch, ...sources, ...purchaseSearchStages(params), ...selection,
      { $project: resultProjection },
      ...(order.score ? [] : [{ $sort: { ...order, _id: 1 } }]),
    ], { signal, batchSize, allowDiskUse: true }).toArray(),
  ]);
  signal.throwIfAborted();
  const byId = new Map(observations.map(row => [String(row._id), rankingInput(row)]));
  const market = inventory.map(row => byId.get(String(row._id)) ?? rankingInput(row));
  const score = purchaseScorer(market, preferences);
  const context = marketPrices(market);
  const check = priceCheck(context);
  const candidates = observations.flatMap(row => {
    const id = String(row._id);
    const ad = byId.get(id)!;
    if (ad.price_on_request && ad.price_total != null) return [];
    if (below > 0 && (check(ad).price_vs_avg_pct ?? Infinity) > -below) return [];
    const address = preferences.addresses?.[id];
    const ranking = score(address ? rankingInput(ad, address) : ad);
    return ranking.score < minimum ? [] : [{ id, row, ranking }];
  });
  if (order.score) candidates.sort((a, b) => b.ranking.score - a.ranking.score ||
    Number(b.row.processed_at) - Number(a.row.processed_at) || a.id.localeCompare(b.id));
  // A cached first page must never be extended with a different ranking.
  const revision = createHash('sha256');
  for (const { id, ranking } of candidates) {
    const ad = byId.get(id)!;
    revision.update(id).update(JSON.stringify([ranking, ad.price_total, ad.package_eur, ad.parking_treatment, check(ad)]));
  }
  const rows: WithId<Document>[] = candidates.slice(offset, offset + limit).map(({ row, ranking }) =>
    ({ ...row, bezirk: ranking.district, ranking }));
  return { ...context, rows, revision: revision.digest('hex'), count: [{ n: candidates.length }] };
}
