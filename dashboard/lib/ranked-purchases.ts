import requestPatterns from '../data/price-on-request.json';
import { createHash } from 'node:crypto';
import type { Db, Document, WithId } from 'mongodb';
import { listingLocation } from './listing-location';
import { validateDistrict, validateMinScore } from './validators';
import { purchaseScorer, type RankingPreferences } from './purchase-ranking';
import { purchaseInventoryStages, purchaseSearchStages } from './purchase-quality';
import { listingOrder, sourceStages } from './purchase-listing-query';
import { priceCheck, priceProject, type PriceContext } from './price-check';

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
    return { _id, n, median_m2, avg_price: ads.reduce((sum, x) => sum + x.price_total, 0) / n };
  });
  const projects = [...groups.values()].flatMap(ads => {
    const sizes = ads.map(x => x.area_m2);
    return Math.max(...sizes) >= Math.min(...sizes) * 1.05 ? [{ ids: ads.map(x => x._id) }] : [];
  });
  return { zones, projects };
}

export async function listingRanking(db: Db, row: Document, preferences: RankingPreferences = {}) {
  const ad = rankingInput(row, preferences.addresses?.[String(row._id)]);
  const inventory = ad.bezirk ? await withRankingDeadline(signal => marketRows(db, districtStages(ad.bezirk), signal)) : [];
  if (!inventory) return undefined;
  return purchaseScorer(inventory.map(item => rankingInput(item)), preferences)(ad);
}

export async function rankedPurchases(db: Db, params: URLSearchParams, selection: Document[],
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
