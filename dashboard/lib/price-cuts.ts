import type { Db, Document } from 'mongodb';
import { purchaseTabs } from './default-tab-cache';
import { districts } from './district-names';
import { COLLECTIONS } from './listing-queries';
import { PHOTO_QUERY } from './listing-photo';
import { timestamp } from './market-history';
import { priceTimeline } from './property-prices';
import { currentPurchase, livingAreaStages, ordinarySale, termsRevision } from './purchase-quality';
import { tenureExclusions, tenureFacts } from './purchase-tenure';
import { SOURCE_LABELS } from './utils';

export const cutDays = 14;
const minPct = 2, maxPct = 30;

// A replacement URL inherits the old ad's discovery date and price history.
// Only later changes belong to the replacement, not its opening ask.
function lastReplacement(row: Document, now: number) {
  const events: Document[] = row.relist_events ?? [];
  let latest = 0;
  for (const [i, event] of events.entries()) {
    if (event.prior_url && event.prior_url !== (events[i + 1]?.prior_url ?? row.url)) {
      latest = Math.max(latest, timestamp(event.republished_at, now + 300000) ?? 0);
    }
  }
  return latest;
}

export function recentCut(row: Document, now = Date.now()) {
  const asks = priceTimeline(row, now)?.asks ?? [];
  const current = asks.at(-1), before = asks.at(-2);
  if (!current?.price || !current.at || !before?.price || current.at < now - cutDays * 86_400_000) return null;
  const { price, at } = current;
  if (at <= lastReplacement(row, now)) return null;
  // Raising an ask and lowering it again is not a reduction.
  if (asks.slice(0, -1).some(ask => ask.price != null && ask.price < before.price!)) return null;
  const pct = (1 - price / before.price) * 100;
  // Larger falls are usually corrected ads. A ratio near 1.2 is one price with and without 20% VAT, often rounded.
  if (pct < minPct || pct > maxPct || Math.abs(before.price / price - 1.2) < .003) return null;
  return { before: before.price, price, pct, at };
}

// These prices do not compare with a vacant home sold to an owner-occupier.
function differentTerms(terms: ReturnType<typeof tenureFacts>) {
  return terms.is_auction || terms.restricted_use || terms.leasehold_disclosed || terms.possession.endsWith('tenancy');
}

// An owner price and a second amount in the same project description are not
// sufficient. The second amount must itself be labelled as an investor price.
function statesNetPrice(ad: Document, matches: (amount: number) => boolean) {
  const text = [ad.title, ad.description, ad.purchase_description, ad.special_features].flat().join('\n');
  const amounts = /(?<!\d)(?:\d{1,3}([.,'’\s])\d{3}(?:\1\d{3})*(?!\d|[.,'’]\d{3})|\d{5,8}(?!\d))/g;
  for (const match of text.matchAll(amounts)) {
    if (!matches(Number(match[0].replace(/\D/g, '')))) continue;
    const before = text.slice(0, match.index).trimEnd().replace(/(?:eur|€)$/i, '').trimEnd();
    const after = text.slice(match.index + match[0].length).replace(/^(?:[,.][\d–-]{1,2})?\s*(?:eur|€)?\s*/i, '');
    if (/\b(?:ab|bis)\s*:?$/i.test(before) || /^(?:bis\b|[–-]\s*(?:€|eur|\d))/i.test(after)) continue;
    if (/\b(?:anleger(?:kauf)?preis|für (?:den )?anleger|netto[- ]?(?:kauf)?preis|netto)\s*[:=–-]?$/i.test(before)
      || /^(?:netto\b|für (?:den )?anleger\b|(?:zzgl\.?|zuzüglich|exkl\.?|plus|\+)\s*(?:20\s*%\s*)?(?:u\.?\s*st|mwst|umsatzsteuer|vat)\b)/i.test(after)) return true;
  }
  return false;
}

function knownCheaper(price: number, since: number, copy: Document, now: number) {
  const terms = tenureFacts(copy);
  if (differentTerms(terms)) return false;
  const matches = (amount: number) => Math.abs(amount / price - 1) < .005;
  if (terms.owner_price && terms.owner_price > price && statesNetPrice(copy, matches)) return true;
  if (terms.investor_only || (terms.owner_price && terms.owner_price !== copy.price_total)) return matches(copy.price_total);
  return !!priceTimeline(copy, now)?.asks.some(ask => ask.price != null && ask.price * (1 - minPct / 100) < price &&
    (ask.at == null || ask.at < since));
}

export function rankCuts(rows: Document[], now = Date.now(), linked: Document[] = []) {
  const seen = new Set<string>();
  const cuts = rows.flatMap(row => {
    // Few homes have a recent cut. Check that before reading the whole ad.
    const cut = recentCut(row, now);
    if (!cut) return [];
    const terms = tenureFacts(row);
    if (differentTerms(terms) || terms.investor_only || (terms.owner_price && terms.owner_price !== row.price_total)) return [];
    if (row.property_id) {
      // A new, more expensive duplicate catching up with a cheaper offer
      // does not lower the price of the home, even within the last 14 days.
      const since = Math.max(now - cutDays * 86_400_000, timestamp(row.first_scraped_at, cut.at) ?? cut.at, lastReplacement(row, now));
      if (linked.some(copy => copy.property_id === row.property_id && String(copy._id) !== String(row._id) &&
        knownCheaper(cut.price, since, copy, now))) return [];
    }
    const district = districts[(Number(row.bezirk) - 1010) / 10];
    return district ? [{ ...cut, district, id: String(row._id), postcode: String(row.bezirk),
      rooms: Number(row.rooms), area: Number(row.area_m2), source: SOURCE_LABELS[row.source_enum] ?? '',
      revision: typeof row.terms_revision === 'string' ? row.terms_revision : null, property: row.property_id }] : [];
  }).sort((a, b) => b.pct - a.pct || b.at - a.at || a.id.localeCompare(b.id));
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
      { $match: { _id: { $in: changed.map(row => row._id) }, ...currentPurchase(), $and: [PHOTO_QUERY],
        price_is_estimated: { $ne: true }, price_total: { $gt: 0 }, area_m2: { $gt: 0 }, rooms: { $gt: 0 } } },
      // The limit is never reached. Without it, Mongo merges both matches and reads old ads for a tenancy too.
      { $limit: 1e6 }, { $match: { $and: tenureExclusions({}) } },
      { $set: { terms_revision: termsRevision } }, ...livingAreaStages,
      { $project: { terms_revision: 1, title: 1, description: 1, purchase_description: 1, special_features: 1, bezirk: 1, source_enum: 1, property_id: 1, rooms: 1, area_m2: 1, price_total: 1, price_history: 1,
        url: 1, relist_events: 1, price_at_scrape: 1, first_scraped_at: 1, price_checked_at: 1, processed_at: 1 } },
    ], { timeoutMS: 5000 }).toArray();
    const now = Date.now();
    const homes = [...new Set(rows.filter(row => row.property_id && recentCut(row, now)).map(row => row.property_id))];
    // Withdrawn ads still show what the home cost before.
    const linked = homes.length ? await listings.find({ ...ordinarySale, property_id: { $in: homes } }, { projection: {
      title: 1, description: 1, purchase_description: 1, special_features: 1, available_from: 1, availability_status: 1,
      leasehold: 1, ownership: 1, property_id: 1, area_m2: 1,
      price_total: 1, price_on_request: 1, price_history: 1, price_at_scrape: 1, first_scraped_at: 1, price_checked_at: 1,
      processed_at: 1, listing_status: 1, url_is_valid: 1 }, timeoutMS: 5000 }).toArray() : [];
    return rankCuts(rows, now, linked);
  });
  return { cuts: page, loadedAt };
}

// Only advertise a representative from the public report. Its cache can
// outlive the 14-day window or a change to the terms on the detail page.
export async function indexableCuts(db: Db) {
  const { cuts } = await loadPriceCuts(db);
  const since = Date.now() - cutDays * 86_400_000;
  return cuts.filter(cut => cut.at >= since && cut.revision && /^[a-f0-9]{24}$/.test(cut.id));
}
