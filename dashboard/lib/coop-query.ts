import { Document } from 'mongodb';
import { distinctCoopUnits } from './coop-units';
import { ACTIVE_LISTING_QUERY, COLLECTIONS } from './listing-queries';
import { coerceDateExpr } from './mongo-date';

// Parking spots / storage units occasionally slip through a builder's own site
// tagged as "Wohnung" (e.g. a 12,5 m² Stellplatz) — below this, it isn't housing.
export const MIN_LIVABLE_AREA_M2 = 15;

// Older Willhaben sales were tagged as transfers when the page mentioned
// a co-op and a handover. They cannot supply a rental contribution.
export const EXCLUDE_INELIGIBLE_TRANSFERS = {
  $nor: [
    { coop_kind: 'private_transfer', transfer_status: { $in: ['reserved', 'not_transfer'] } },
    { coop_kind: 'private_transfer', url: /\/iad\/immobilien\/d\/eigentumswohnung\//i },
  ],
};

// Older Willhaben records can contain the tenant's one-time fee in price_total.
// Only verified monthly fields or the advertised rent box can supply this amount.
export function privateTransferRent(row: Document): number | null {
  return monthlyRent(row.monthly_rent_eur);
}

export function upfrontContribution(amount: unknown): number | null {
  return typeof amount === 'number' && Number.isFinite(amount) && amount >= 0 ? amount : null;
}

export function monthlyRent(rent: unknown): number | null {
  return typeof rent === 'number' && Number.isFinite(rent) && rent > 0 ? rent : null;
}

/** The single definition of "a co-op unit we are willing to show", shared by
 * /coop and the map. Both surfaces MUST import this: when they each kept their
 * own copy, the map's purchase-tuned €/m² floor silently excluded every co-op
 * rental while /coop listed them, and nothing flagged the divergence.
 *
 * Co-op RENTALS have a low €/m² and no purchase price, so the purchase-tuned
 * filters deliberately do not appear here.
 * Builder-direct only: Willhaben-sourced rows are excluded because they link
 * to Willhaben (not the builder's reservation page) and can leak mis-tagged
 * for-sale (Eigentum) units in as rentals.
 * buyable:false is a POSITIVE rental confirmation the poller stamps on every
 * unit it emits (buy-option units are dropped at scrape). Requiring it (not
 * just $ne:true) also hides legacy rows scraped before this flag existed —
 * they reappear within one poll cycle once re-scraped as rentals.
 * bezirk + area_m2 are a defense-in-depth guard, independent of the flags
 * above: the (now-disabled) standalone ÖVW/Familienwohnbau/BWSG adapters had
 * no Vienna scoping and no housing-size floor, so a stray non-Wien or
 * garage/storage row must never render regardless of DB state. */
/** "A private co-op transfer we are willing to show" — the /coop/private rubric.
 *
 * Deliberately NOT coopBaseQuery() with a flag flipped. That query is
 * builder-direct by construction: it excludes `coop_source: 'willhaben'` and
 * requires the `buyable:false` stamp that only the mygewo poller writes. Private
 * transfers are the exact opposite — they are Willhaben ads, and no builder ever
 * stamps them. Sharing one query would mean either letting for-sale units leak
 * into /coop or showing nothing here.
 *
 * `coop_kind` is the whole gate: it is written only after BOTH a transfer marker
 * and a co-op marker matched (see extract_is_private_coop_transfer), so a fitted-
 * kitchen Ablöse on an ordinary rental never reaches this page.
 *
 * bezirk + area_m2 mirror the builder-direct guard: a stray non-Wien row or a
 * garage tagged "Wohnung" must not render regardless of DB state. */
export function privateCoopQuery(): Document {
  return {
    coop_kind: 'private_transfer',
    ...ACTIVE_LISTING_QUERY,
    ...EXCLUDE_INELIGIBLE_TRANSFERS,
    bezirk: { $regex: '^1\\d{3}$' },
    $or: [{ area_m2: null }, { area_m2: { $gte: MIN_LIVABLE_AREA_M2 } }],
  };
}

export function coopBaseQuery(): Document {
  return {
    is_genossenschaft: true,
    ...ACTIVE_LISTING_QUERY,
    // Older transfers may lack coop_source and store a one-time fee in price_total.
    coop_kind: { $ne: 'private_transfer' },
    coop_source: { $ne: 'willhaben' },
    buyable: false,
    bezirk: { $regex: '^1\\d{3}$' },
    // { area_m2: null } already matches missing/undefined fields in MongoDB —
    // no separate $exists:false clause needed.
    $or: [{ area_m2: null }, { area_m2: { $gte: MIN_LIVABLE_AREA_M2 } }],
  };
}

// History also needs to recognize the same ad when all of its URLs are offline.
export function privateTransferKey() {
  const ad = { $regexFind: {
    input: { $cond: [{ $eq: [{ $type: '$url' }, 'string'] }, '$url', ''] },
    regex: /^https?:\/\/(?:www\.)?willhaben\.at\/iad\/immobilien\/d\/mietwohnungen\/wien\/[^/?#]+\/[^/?#]+-([0-9]+)\/?(?:[?#].*)?$/i,
  } };
  return { $let: { vars: { ad }, in: { $ifNull: [{ $arrayElemAt: ['$$ad.captures', 0] }, '$_id'] } } };
}

// A title edit changes the Willhaben slug, but the terminal rental ad ID stays
// the same. Rechecks follow redirects and update only status and costs. Apply
// those facts to the latest scrape before filtering. The rental directory
// keeps the aliases long enough to preserve its already indexed detail URL.
export function privateTransferStages(keepAliases = false): Document[] {
  return [
    // A direct 404 retires this URL. A sibling may still resolve to the live ad.
    { $match: { coop_kind: 'private_transfer', transfer_status: { $ne: 'expired' } } },
    { $set: { _scraped: coerceDateExpr({ $ifNull: ['$processed_at', null] }) } },
    { $set: {
      _observed: { $ifNull: ['$transfer_checked_at', '$_scraped'] },
      _rentDate: { $ifNull: ['$rent_verified_at', '$_scraped'] },
      // Only this URL's own positive check can extend its sitemap eligibility.
      transfer_checked_at: { $cond: [{ $eq: ['$transfer_status', 'active'] }, '$transfer_checked_at', null] },
    } },
    { $setWindowFields: {
      partitionBy: privateTransferKey(),
      sortBy: { _observed: -1, _id: -1 },
      output: {
        _current: { $top: { sortBy: { _scraped: -1, _id: -1 }, output: '$_id' } },
        // A successful status check need not have established the rent.
        monthly_rent_eur: { $top: { sortBy: { _rentDate: -1, _id: -1 }, output: '$monthly_rent_eur' } },
        transfer_status: { $first: '$transfer_status' }, own_funds: { $first: '$own_funds' },
        contribution_estimate_eur: { $first: '$contribution_estimate_eur' },
        original_contribution_eur: { $first: '$original_contribution_eur' },
        comparable_contribution: { $first: '$comparable_contribution' },
        abloese_eur: { $first: '$abloese_eur' },
      },
    } },
    { $match: { ...privateCoopQuery(), transfer_status: { $ne: 'sold' },
      ...(!keepAliases && { $expr: { $eq: ['$_id', '$_current'] } }) } },
  ];
}

export function builderOfferStages(): Document[] {
  return [{ $match: coopBaseQuery() }, ...distinctCoopUnits()];
}

export function coopInventoryStages(mode: 'current' | 'directory' = 'current'): Document[] {
  return [
    // The directory resolves its own representative after freshness and photo checks.
    ...(mode === 'directory' ? [{ $match: coopBaseQuery() }] : builderOfferStages()),
    { $unionWith: { coll: COLLECTIONS.LISTINGS, pipeline: privateTransferStages(mode === 'directory') } },
  ];
}
