import type { Db, Document } from 'mongodb';
import { purchaseTabs } from './default-tab-cache';
import { districts } from './district-names';
import { COLLECTIONS } from './listing-queries';
import { PHOTO_QUERY } from './listing-photo';
import { median } from './market-history';
import { priceTimeline } from './property-prices';
import { currentPurchase, livingAreaStages } from './purchase-quality';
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

export function rankCuts(rows: Document[], now = Date.now()) {
  const seen = new Set<string>();
  const cuts = rows.flatMap(row => {
    const terms = tenureFacts(row);
    if (terms.investor_only || terms.is_auction || terms.restricted_use || terms.leasehold_disclosed ||
        terms.possession.endsWith('tenancy') || (terms.owner_price && terms.owner_price !== row.price_total)) return [];
    const cut = recentCut(row, now);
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
    return rankCuts(rows);
  });
  return { cuts: page, loadedAt, typical: median(page.map(cut => cut.pct)) };
}
