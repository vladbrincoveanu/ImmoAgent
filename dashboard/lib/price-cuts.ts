import type { Db, Document } from 'mongodb';
import { purchaseTabs } from './default-tab-cache';
import { districts } from './district-names';
import { COLLECTIONS } from './listing-queries';
import { PHOTO_QUERY } from './listing-photo';
import { priceTimeline } from './property-prices';
import { currentPurchase, livingAreaStages, ordinarySale } from './purchase-quality';
import { tenureExclusions, tenureFacts } from './purchase-tenure';
import { SOURCE_LABELS } from './utils';

export const cutDays = 14;
const minPct = 2, maxPct = 30;

export function recentCut(row: Document, now = Date.now()) {
  const asks = priceTimeline(row, now)?.asks ?? [];
  const current = asks.at(-1), before = asks.at(-2);
  if (!current?.price || !current.at || !before?.price || current.at < now - cutDays * 86_400_000) return null;
  const { price, at } = current;
  // Raising an ask and lowering it again is not a reduction.
  if (asks.slice(0, -1).some(ask => ask.price != null && ask.price < before.price!)) return null;
  const pct = (1 - price / before.price) * 100;
  // Larger falls are usually corrected ads. A ratio near 1.2 is one price with and without 20% VAT, often rounded.
  if (pct < minPct || pct > maxPct || Math.abs(before.price / price - 1.2) < .003) return null;
  return { before: before.price, price, pct, at };
}

// Compare a cut with the home's other ads. Each ad keeps its own dated history.
function knownCheaper(cut: { before: number; price: number; at: number }, copy: Document, now: number) {
  const { owner_price, investor_only, is_auction } = tenureFacts(copy);
  const offer = priceTimeline(copy, now);
  // The other ad still states a higher price for owner-occupiers, so the new ask is for investors.
  // Portals are read at different times, so its last check can be a little older than the cut.
  if (owner_price && owner_price > cut.price && offer && !offer.archived && (offer.checked ?? 0) >= cut.at - 2 * 86_400_000) return true;
  if (investor_only || is_auction || (owner_price && owner_price !== copy.price_total)) {
    return !is_auction && Math.abs(copy.price_total / cut.price - 1) < .005;
  }
  // The home was already this cheap elsewhere before the period began.
  return !!offer?.asks.some(ask => ask.price != null && ask.price * (1 - minPct / 100) < cut.price &&
    (ask.at == null || ask.at < now - cutDays * 86_400_000));
}

export function rankCuts(rows: Document[], now = Date.now(), linked: Document[] = []) {
  const seen = new Set<string>();
  const cuts = rows.flatMap(row => {
    const terms = tenureFacts(row);
    if (terms.investor_only || terms.is_auction || terms.restricted_use || terms.leasehold_disclosed ||
        terms.possession.endsWith('tenancy') || (terms.owner_price && terms.owner_price !== row.price_total)) return [];
    const cut = recentCut(row, now);
    if (cut && row.property_id && linked.some(copy => copy.property_id === row.property_id &&
        String(copy._id) !== String(row._id) && knownCheaper(cut, copy, now))) return [];
    const district = districts[(Number(row.bezirk) - 1010) / 10];
    return cut && district ? [{ ...cut, district, id: String(row._id), postcode: String(row.bezirk),
      rooms: Number(row.rooms), area: Number(row.area_m2), source: SOURCE_LABELS[row.source_enum] ?? '',
      property: row.property_id }] : [];
  }).sort((a, b) => b.pct - a.pct || b.at - a.at);
  return cuts.filter(({ property, postcode, before, price, area }) => {
    // Agents repeat a flat across sites, sometimes before we have matched the ads.
    const keys = [[postcode, before, price, Math.round(area)].join('/'), ...(property ? [String(property)] : [])];
    const repeated = keys.some(key => seen.has(key));
    keys.forEach(key => seen.add(key));
    return !repeated;
  }).map(({ property: _, ...cut }) => cut);
}
export type PriceCut = ReturnType<typeof rankCuts>[number];

export async function loadPriceCuts(db: Db) {
  const { page, loadedAt } = await purchaseTabs.read('price-cuts', async () => {
    const listings = db.collection(COLLECTIONS.LISTINGS);
    // In one query Mongo runs the sale rules' text checks on every fresh ad, which takes seconds.
    const changed = await listings.find({ 'price_history.0': { $exists: true } }, { projection: { _id: 1 }, timeoutMS: 5000 }).toArray();
    const rows = await listings.aggregate([
      { $match: { _id: { $in: changed.map(row => row._id) }, ...currentPurchase(), $and: [PHOTO_QUERY, ...tenureExclusions({})],
        price_is_estimated: { $ne: true }, price_total: { $gt: 0 }, area_m2: { $gt: 0 }, rooms: { $gt: 0 } } },
      ...livingAreaStages,
      { $project: { title: 1, description: 1, purchase_description: 1, special_features: 1, bezirk: 1, source_enum: 1, property_id: 1, rooms: 1, area_m2: 1, price_total: 1, price_history: 1,
        price_at_scrape: 1, first_scraped_at: 1, price_checked_at: 1, processed_at: 1 } },
    ], { timeoutMS: 5000 }).toArray();
    const now = Date.now();
    const homes = [...new Set(rows.filter(row => row.property_id && recentCut(row, now)).map(row => row.property_id))];
    // Withdrawn ads still show what the home cost before.
    const linked = homes.length ? await listings.find({ ...ordinarySale, property_id: { $in: homes } }, { projection: {
      title: 1, description: 1, purchase_description: 1, special_features: 1, available_from: 1, property_id: 1, area_m2: 1,
      price_total: 1, price_on_request: 1, price_history: 1, price_at_scrape: 1, first_scraped_at: 1, price_checked_at: 1,
      processed_at: 1, listing_status: 1, url_is_valid: 1 }, timeoutMS: 5000 }).toArray() : [];
    return rankCuts(rows, now, linked);
  });
  return { cuts: page, loadedAt };
}
