import type { Db, Document } from 'mongodb';
import { timestamp } from './market-history';
import { ordinarySale } from './purchase-quality';
import { plausiblePurchaseRate } from './purchase-listing-query';

type Ask = { at: number | null; price: number | null };
export type PriceSource = {
  source: string;
  url: string | null;
  checked: number | null;
  archived: boolean;
  asks: Ask[];
};

export function priceTimeline(row: Document, now = Date.now()): PriceSource | null {
  const date = (value: unknown) => timestamp(value, now + 300000);
  const asks: Ask[] = [];
  function add(item: Document, at: number | null) {
    const price = item.price_total;
    if (price == null ? item.price_on_request !== true :
      (!Number.isFinite(price) || !plausiblePurchaseRate(price / row.area_m2))) return;
    if (asks.length && asks[asks.length - 1].price === price) return;
    asks.push({ price: price ?? null, at });
  }

  // Each stored entry is the *old* ask at the time we detected its replacement.
  // Never date an old price with the new price's observation timestamp.
  let since = date(row.first_scraped_at);
  const history = Array.isArray(row.price_history) ? row.price_history : [];
  // Some relisted ads retained changes from before the current listing began.
  const firstChange = date(history[0]?.recorded_at);
  if (since && firstChange && since > firstChange) since = null;
  if (row.price_at_scrape && !history[0]?.price_on_request) {
    add({ price_total: row.price_at_scrape }, since);
    if (history[0]?.price_total !== row.price_at_scrape) since = null;
  }
  for (const previous of history) {
    if (!previous) continue;
    add(previous, date(previous.date) ?? since);
    since = date(previous.recorded_at);
  }
  const last = Math.max(date(row.processed_at) ?? 0, date(row.price_checked_at) ?? 0, since ?? 0) || null;
  add(row, since ?? (asks.length ? null : last));
  if (!asks.length || asks[asks.length - 1].price !== row.price_total) return null;
  const archived = row.listing_status === 'taken' || row.url_is_valid === false;
  return {
    source: row.source_enum || 'Listing', asks, checked: last, archived,
    url: !archived && typeof row.url === 'string' && /^https:\/\//.test(row.url) ? row.url : null,
  };
}

export async function propertyPrices(db: Db, listing: Document): Promise<PriceSource[]> {
  if (listing.is_genossenschaft || listing.coop_kind === 'private_transfer') return [];
  const peers = typeof listing.property_id === 'string' && listing.property_id
    ? await db.collection('listings').find({
      ...ordinarySale, property_id: listing.property_id, _id: { $ne: listing._id },
    }, { projection: {
      source_enum: 1, url: 1, area_m2: 1, price_total: 1, price_on_request: 1, price_history: 1, price_at_scrape: 1,
      first_scraped_at: 1, processed_at: 1, price_checked_at: 1, url_is_valid: 1, listing_status: 1,
    } }).limit(50).toArray() : [];

  // Slug changes can leave overlapping histories. Keep the selected URL and
  // its confirmed last ask, merging dated observations in chronological order.
  const sources = new Map<string, PriceSource>();
  const others = peers.map(row => priceTimeline(row)).filter((p): p is PriceSource => !!p)
    .sort((a, b) => Number(a.archived) - Number(b.archived) || (b.checked ?? 0) - (a.checked ?? 0));
  for (const offer of [priceTimeline(listing), ...others]) {
    if (!offer) continue;
    const existing = sources.get(offer.source);
    if (!existing) sources.set(offer.source, offer);
    else {
      const extra = offer.asks.filter(a => a.at && a.at < (existing.checked ?? 0)
        && !existing.asks.some(e => e.at === a.at));
      if (!extra.length) continue;
      // Re-sorting the selected series would move undated changes past the current price.
      const current = existing.asks[existing.asks.length - 1];
      if (current.at == null) existing.asks.pop();
      for (const point of extra) {
        const next = existing.asks.findIndex(a => a.at != null && a.at > point.at!);
        existing.asks.splice(next < 0 ? existing.asks.length : next, 0, point);
      }
      existing.asks.push(current.at == null ? current : { price: current.price, at: existing.checked });
    }
  }
  // Another alias can put a different price between two equal observations.
  for (const offer of sources.values()) {
    offer.asks = offer.asks.filter((ask, i, all) => !i || ask.price !== all[i - 1].price);
  }
  return [...sources.values()];
}
