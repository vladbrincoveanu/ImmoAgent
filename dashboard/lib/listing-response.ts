import type { Db, Document } from 'mongodb';
import { buyerFacts } from './top-listings';
import { listingAssessment, publicScore, routedMinutes } from './ranked-purchases';
import { purchaseFacts } from './purchase-listing-query';
import { propertyPrices } from './property-prices';
import { currentListingsById, walkMinutes } from './purchase-quality';
import { listingPhoto, photoGallery } from './listing-photo';
import { privateTransferRent } from './coop-query';
import { ObjectId } from './mongodb';
import { currentScores, DEFAULT_PROFILE, profileScore } from './profile';
import { listingWithArea } from './nearby-places';

/** One home as the site shows it. `full` adds the gallery and other publishers' prices. */
export async function listingResponse(db: Db, raw: Document, profile: string, full = true) {
  const assessment = raw.is_genossenschaft || raw.coop_kind === 'private_transfer' ? null : await listingAssessment(db, raw);
  const listing = assessment?.row ?? raw;

  // Flatten for response
  const result: Record<string, unknown> = { _id: listing._id.toString() };
  for (const [key, value] of Object.entries(listing)) {
    if (['_id', 'terms_revision', 'linked_terms', 'owner_parking_candidate', 'entrance_label', 'street_label', 'floors_unclear'].includes(key)) continue;
    if (value instanceof ObjectId) {
      result[key] = value.toString();
    } else {
      result[key] = value;
    }
  }
  // Override the score field to reflect the active profile
  result['image_url'] = listingPhoto(listing);
  result['photos'] = full ? await photoGallery(db, listing.url) : [];
  result['price_sources'] = full ? await propertyPrices(db, raw) : [];
  if (listing.coop_kind === 'private_transfer') result['price_total'] = privateTransferRent(listing);
  result['ubahn_walk_minutes'] = walkMinutes(listing);
  result['scores'] = currentScores(listing);
  result['score'] = profileScore(listing, profile);
  result['profile'] = profile;
  const pin = listingWithArea(listing, { original: raw });
  // Keep the legacy source estimates for API clients. Never reuse a stale
  // radius after the address is rechecked or present it as measured accuracy.
  const estimate = pin.coordinate_source === 'exact' ? 10 : pin.coordinate_source === 'landmark' ? 200 : null;
  Object.assign(result, pin, purchaseFacts(listing), {
    coordinate_precision_m: estimate,
    coordinate_precision_basis: estimate == null ? null : 'source_estimate',
  });
  if (pin.coordinate_source !== 'landmark') result.landmark_hint = null;

  if (assessment) {
    Object.assign(result, buyerFacts(listing), assessment.check, {
      ranking: assessment.ranking, score: publicScore(assessment.ranking), scores: null,
      ubahn_walk_minutes: routedMinutes(assessment.ranking), score_breakdown: null,
    });
    for (const key of ['description', 'purchase_description', 'image_urls', 'headline_price', 'home', 'building', 'entrance']) delete result[key];
  }
  return result;
}

// What a card on the shortlist shows and calculates with.
const savedFields = ['title', 'price_total', 'package_eur', 'estimated_down_pct', 'bezirk', 'area_m2', 'rooms',
  'ubahn_walk_minutes', 'is_genossenschaft', 'coop_kind',
  'commission_free', 'betriebskosten', 'betriebskosten_estimated', 'ruecklage_eur_month', 'monthly_charges_eur',
  'possession', 'restricted_use', 'leasehold_disclosed', 'advertised_lease_end', 'completion', 'advertised_handover', 'vacancy_disclosed'];

/** Homes by ID: null when the ad is gone. A home that couldn't be assessed is left out. */
export async function savedHomes(db: Db, ids: string[]) {
  const rows = await currentListingsById(db, ids.map(id => new ObjectId(id)));
  const homes = await Promise.all(ids.map(async id => {
    const row = rows.find(row => String(row._id) === id.toLowerCase());
    if (!row) return [id, null] as const;
    try {
      const home = await listingResponse(db, row, DEFAULT_PROFILE, false);
      return [id, Object.fromEntries(savedFields.map(key => [key, home[key]]))] as const;
    } catch (err) {
      console.error('[/api/listings/saved]', err);
    }
  }));
  return Object.fromEntries(homes.filter(home => !!home));
}
