import type { Collection, Document } from 'mongodb';
import { advertisedFacts } from './ad-facts';
import { districts } from './district-names';
import { sourceLink } from './listing-link';
import { listingLocation } from './listing-location';
import { detailPhotos, PHOTO_QUERY } from './listing-photo';
import { surroundings } from './nearby-places';
import { priceTimeline } from './property-prices';
import { purchaseFacts } from './purchase-listing-query';
import { packageStages } from './purchase-package';
import { currentPurchase, livingAreaStages, termsRevision } from './purchase-quality';
import { SOURCE_LABELS } from './utils';

const fields = { $project: {
  bezirk: 1, title: 1, address: 1, coordinates: 1, coordinate_source: 1, url: 1, source_enum: 1,
  image_url: 1, minio_image_path: 1, rooms: 1, area_m2: 1, price_history: 1, price_total: 1,
  price_at_scrape: 1, first_scraped_at: 1, price_checked_at: 1, processed_at: 1,
  package_eur: 1, parking_eur: 1, parking_treatment: 1, description: 1, purchase_description: 1,
  monthly_charges_eur: 1, betriebskosten: 1, betriebskosten_estimated: 1, ruecklage_eur_month: 1, is_provisionsfrei: 1, maklerprovision_pct: 1, availability_status: 1, special_features: 1, available_from: 1, condition: 1, terms: 1,
} };

// Changes when a sale or co-op flat is repriced, let or described differently.
// The hash drops decimals from numbers, so €878.03 and €878.90 must go in as text.
const exact = (field: string) => ({ $convert: { input: field, to: 'string', onNull: '', onError: '' } });
export const shownTerms = { $toString: { $toHashedIndexKey: {
  terms: termsRevision, price: exact('$price_total'), funds: exact('$own_funds'),
  rooms: exact('$rooms'), area: exact('$area_m2'),
} } };

export function saleQuery() {
  return { ...currentPurchase(), $and: [PHOTO_QUERY], price_is_estimated: { $ne: true },
    price_total: { $gt: 0 }, area_m2: { $gt: 0 }, rooms: { $gt: 0 }, address: { $type: 'string' } };
}

function example(rows: Document[], requireChange = false) {
  // Prefer an ad that can demonstrate the loan as well as the asking price.
  rows.sort((a, b) => Number(a.package_eur == null) - Number(b.package_eur == null));
  for (const row of rows) {
    const url = sourceLink(row.url);
    const district = districts[(Number(row.bezirk) - 1010) / 10];
    if (!url || !district || !/^[a-f0-9]{24}$/.test(String(row._id)) ||
        ![row.area_m2, row.rooms].every(Number.isFinite) || !Number.isSafeInteger(row.price_total)) continue;
    const pin = listingLocation(row);
    if (pin.coordinate_source !== 'exact' || !pin.entrance_label) continue;
    // Quote this ad's observations together. The inspector also shows other publishers.
    const history = priceTimeline(row);
    if (!history || (requireChange && history.asks.at(-2)?.price == null)) continue;
    const { transit, places } = surroundings(pin, true);
    if (!transit || !places?.supermarket) continue;
    const facts = purchaseFacts(row);
    const stated = { ...row, ...advertisedFacts(row) };
    if (facts.is_auction || facts.investor_only || facts.guide_price || facts.not_a_home || facts.restricted_use || facts.leasehold_disclosed ||
        facts.possession?.endsWith('tenancy') || (facts.owner_price && facts.owner_price !== row.price_total)) continue;
    const home = {
      sale: {
        id: String(row._id), label: pin.entrance_label, district, rooms: Number(row.rooms),
        condition: typeof row.condition === 'string' ? row.condition.trim() : '',
        costs: { area_m2: row.area_m2, commission_free: facts.commission_free, monthly_charges_eur: stated.monthly_charges_eur,
          betriebskosten: stated.betriebskosten, betriebskosten_estimated: stated.betriebskosten_estimated, ruecklage_eur_month: stated.ruecklage_eur_month,
          building_loan_eur_month: stated.building_loan_eur_month },
        area: Number(row.area_m2), price: Number(row.price_total), photo: detailPhotos(row)[0],
        source: SOURCE_LABELS[history.source] ?? new URL(url).hostname, url,
        previous: history.asks.at(-2), current: history.asks.at(-1)!,
        packagePrice: facts.package_eur, parking: facts.parking_treatment,
        parkingPrice: facts.parking_eur, possession: facts.possession, leased: facts.leasehold_disclosed,
      },
      transit, places,
    };
    return { home, terms: String(row.terms) };
  }
}

export type SaleExample = NonNullable<ReturnType<typeof example>>['home']['sale'];

export async function landingSale(listings: Collection, signal: AbortSignal, failed: (error: unknown) => Document[]) {
  // Look for history on every eligible publisher's ad.
  // Limit by recency before parsing terms. Keep the recent fallback independent of slow scans.
  // Name the index. To choose one, Mongo would first run the text checks once for each candidate, which takes seconds.
  const sample = (match: Document, limit: number) => listings.aggregate([
    { $match: { ...saleQuery(), ...match } },
    { $sort: { _id: -1 } }, { $limit: limit },
    // Hash the stored fields before the next stages correct them.
    { $set: { terms: shownTerms } }, ...livingAreaStages, ...packageStages(), fields,
  ], { hint: { _id: 1 }, signal }).toArray().catch(failed);
  const [changed, recent] = await Promise.all([
    sample({ 'price_history.0': { $exists: true } }, 64),
    sample({}, 40),
  ]);
  return example(changed, true) ?? example(recent);
}
