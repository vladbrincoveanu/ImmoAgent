import requestTerms from '../data/price-on-request.json';
import { createHash } from 'node:crypto';
import type { Db, Document, WithId } from 'mongodb';
import { listingLocation } from './listing-location';
import { validateDistrict, validateMinScore } from './validators';
import { purchaseScorer, type RankingPreferences } from './purchase-ranking';
import { purchaseSearchStages } from './purchase-quality';
import { listingOrder, sourceStages } from './purchase-listing-query';
import { priceCheck, priceFacets, type PriceContext } from './price-check';

// Keep photos and price histories out of the market. The original ad text supplies tenure disclosures.
const fields = ('unit_number url description purchase_description special_features available_from ' +
  'property_id title address bezirk parent_project_id source_enum source price_total price_on_request area_m2 ' +
  'rooms property_type floor floor_level year_built condition building_condition balcony_terrace free_area_m2 garden lift_present ' +
  'availability_status ownership leasehold required_work_eur work_required parking_included compulsory_parking_eur ' +
  'sonderumlage_risk unresolved_costs environmental_evidence coordinates coordinate_source processed_at _unpriced').split(' ');
const projection = Object.fromEntries(fields.map(field => [field, 1]));

// Use the report's complete terms. Short codes like NA also occur within Donaustadt.
const requestMarker = new RegExp(String.raw`(?<![\p{L}\p{N}_])(?:` +
  requestTerms.map(term => term.replaceAll('.', '\\.')).join('|') + String.raw`)(?![\p{L}\p{N}_])`, 'iu');

export function rankingInput(ad: Document, address?: string): Document {
  const bezirk = validateDistrict(String(ad.bezirk ?? ''));
  // A headline may contradict an address but cannot supply a missing house number.
  const explicit = address ?? ad.address;
  const property = listingLocation({ address: explicit, bezirk });
  const pin = !address && property.coordinate_source === 'exact' && ad.title
    ? listingLocation({ ...ad, bezirk }) : property;
  const point = pin.coordinate_source === 'exact' && pin.coordinates;
  const price_on_request = ad.price_on_request === true || [ad.title, ad.description, ad.special_features]
    .flat().some(text => typeof text === 'string' && requestMarker.test(text.replace(/\s+/g, ' ')));
  return { ...ad, bezirk, price_on_request, entrance: point ? [point.lat, point.lon].map(n => n.toFixed(6)).join(',') : null };
}

async function marketRows(db: Db, districtMatch: Document[], signal: AbortSignal) {
  return db.collection('listings').aggregate([...districtMatch,
    ...purchaseSearchStages(new URLSearchParams('sort=date_desc')), { $project: projection }], { signal }).toArray();
}

export async function listingRanking(db: Db, row: Document, preferences: RankingPreferences = {}) {
  const ad = rankingInput(row, preferences.addresses?.[String(row._id)]);
  const inventory = ad.bezirk ? await marketRows(db, [{ $match: { bezirk: ad.bezirk } }], AbortSignal.timeout(10000)) : [];
  return purchaseScorer(inventory.map(item => rankingInput(item)), preferences)(ad);
}

export async function rankedPurchases(db: Db, params: URLSearchParams, selection: Document[],
  preferences: RankingPreferences, offset: number, limit: number, signal: AbortSignal) {
  const district = validateDistrict(params.get('district'));
  const districtMatch = district ? [{ $match: { bezirk: district } }] : [];
  const sources = sourceStages(params);
  const listings = db.collection('listings');
  const order = listingOrder(params);
  const minimum = validateMinScore(params.get('min_score'));
  const below = Math.min(100, Number(params.get('below_avg_pct')));
  // Mongo's facet result has a 16 MB limit. Stream the compact market rows
  // separately and use only candidate ids inside the buyer facet.
  const marketParams = new URLSearchParams('sort=date_desc');
  const [inventory, [page]] = await Promise.all([
    marketRows(db, districtMatch, signal),
    listings.aggregate<PriceContext & { candidates: Document[] }>([
      ...districtMatch, ...sources, ...purchaseSearchStages(params),
      { $facet: {
        candidates: [...selection,
          ...(order.score ? [] : [{ $sort: { ...order, _id: 1 } }]),
          { $project: { _id: 1 } }],
        ...(!sources.length && priceFacets),
      } },
    ], { signal }).toArray(),
  ]);
  const market = inventory.map(row => rankingInput(row));
  const byId = new Map(market.map(row => [String(row._id), row]));
  const score = purchaseScorer(market, preferences);
  const context = sources.length
    ? (await listings.aggregate<PriceContext>([...districtMatch, ...purchaseSearchStages(marketParams),
        { $facet: priceFacets }], { signal }).toArray())[0] : page;
  const check = priceCheck(context);
  const missing = (page?.candidates ?? []).filter(row => !byId.has(String(row._id)));
  // A selected publisher can represent a different observation of the home.
  // Enquiry-only ads have no price and therefore never enter the reference set.
  if (missing.length) {
    for (const row of await listings.find({ _id: { $in: missing.map(x => x._id) } }, { projection, signal }).toArray()) {
      byId.set(String(row._id), rankingInput(row));
    }
  }
  const candidates = (page?.candidates ?? []).flatMap(row => {
    const id = String(row._id);
    const ad = byId.get(id);
    if (!ad || (ad.price_on_request && ad.price_total != null)) return [];
    if (below > 0 && (check(ad).price_vs_avg_pct ?? Infinity) > -below) return [];
    const address = preferences.addresses?.[id];
    const ranking = score(address ? rankingInput(ad, address) : ad);
    return ranking.score < minimum ? [] : [{ id, _id: row._id, ranking, date: ad.processed_at }];
  });
  if (order.score) candidates.sort((a, b) => b.ranking.score - a.ranking.score ||
    Number(b.date) - Number(a.date) || a.id.localeCompare(b.id));
  // A cached first page must never be extended with a different ranking.
  const revision = createHash('sha256');
  for (const { id, ranking } of candidates) revision.update(id).update(JSON.stringify(ranking));
  const selected = candidates.slice(offset, offset + limit);
  const docs = await listings.find({ _id: { $in: selected.map(x => x._id) } }, { signal }).toArray();
  const full = new Map(docs.map(row => [String(row._id), row]));
  const rows: WithId<Document>[] = selected.flatMap(({ id, ranking }) => {
    const row = full.get(id);
    return row ? [{ ...row, ranking }] : [];
  });
  return { ...context, rows, revision: revision.digest('hex'), count: [{ n: candidates.length }] };
}
