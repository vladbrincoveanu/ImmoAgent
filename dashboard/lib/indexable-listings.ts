import { gesibaUnit, hasStreet } from './coop-units';
import type { Db } from 'mongodb';
import { ACTIVE_LISTING_QUERY, COLLECTIONS } from './listing-queries';
import { coopInventoryStages, MIN_LIVABLE_AREA_M2, monthlyRent, privateTransferRent, upfrontContribution } from './coop-query';
import type { Language, Rental } from './coop-directory';
import { comparableLabel, estimateLabel, originalShareLabel } from './contribution';
import { lastChecked, moveInCosts } from './move-in-costs';
import { DISTRICT_CENTROIDS } from './district-centroids';
import { listingPhoto, PHOTO_QUERY } from './listing-photo';

const area = { $convert: { input: '$area_m2', to: 'double', onError: 0, onNull: 0 } };

// Only advertise current, photographed Vienna purchases with meaningful detail pages.
export const indexableListing = {
  ...ACTIVE_LISTING_QUERY, ...PHOTO_QUERY,
  is_genossenschaft: { $ne: true }, coop_kind: { $ne: 'private_transfer' },
  bezirk: { $in: Object.keys(DISTRICT_CENTROIDS) },
  title: { $type: 'string' as const, $regex: /\S/ },
  area_m2: { $gt: 0 }, price_total: { $gt: 0 },
  $expr: { $and: [
    { $gte: ['$price_total', { $multiply: [area, 1000] }] },
    { $lte: ['$price_total', { $multiply: [area, 20000] }] },
  ] },
};

function sourceKey(value: unknown) {
  if (typeof value !== 'string' || !URL.canParse(value)) return null;
  const url = new URL(value);
  if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password) return null;
  const number = gesibaUnit(url.href);
  if (number) return 'gesiba:' + number;
  if (/^(www\.)?willhaben\.at$/i.test(url.hostname)) {
    const ad = url.pathname.match(/[-/](\d{6,})\/?$/)?.[1];
    if (ad) return 'willhaben:' + ad;
  }
  url.hash = '';
  return url.href;
}

function recent(value: unknown, now: number) {
  const ms = value instanceof Date ? value.getTime()
    : typeof value === 'number' ? (value < 1e12 ? value * 1000 : value) : NaN;
  return ms >= now - 7 * 86400000 && ms <= now + 300000;
}

// Use the very same public inventory for search, listing metadata and the
// sitemap. Private ads never supply free text to the directory or snippets.
export async function indexableRentals(db: Db, postcode?: string, language: Language = 'de'): Promise<Rental[]> {
  const now = Date.now();
  const rows = await db.collection(COLLECTIONS.LISTINGS).aggregate(coopInventoryStages('directory'), { timeoutMS: 3000 }).match({
    bezirk: { $in: Object.keys(DISTRICT_CENTROIDS).filter(code => !postcode || postcode === code) },
    area_m2: { $gte: MIN_LIVABLE_AREA_M2 }, rooms: { $gt: 0 },
    title: { $type: 'string', $regex: /\S/ },
    availability_result: { $nin: ['removed', 'reserved', 'sold'] },
    transfer_status: { $nin: ['reserved', 'sold', 'expired'] },
  }).sort({ _id: 1 }).project({
    bezirk: 1, url: 1, builder_url: 1, address: 1, bautraeger: 1, coop_kind: 1,
    area_m2: 1, rooms: 1, price_total: 1, monthly_rent_eur: 1, own_funds: 1,
    contribution_estimate_eur: 1, original_contribution_eur: 1, comparable_contribution: 1,
    image_url: 1, minio_image_path: 1,
    first_scraped_at: 1, processed_at: 1, transfer_checked_at: 1, transfer_status: 1,
    availability_result: 1, availability_checked_at: 1,
    deposit_eur: 1, deposit_months: 1, abloese_eur: 1, provider_checked_at: 1, provider_terms_checked_at: 1,
  }).toArray();
  const transferLabel = language === 'de' ? 'Private Weitergabe' : 'Private transfer';
  const providerLabel = language === 'de' ? 'Bauträger' : 'Housing provider';
  const units = new Map<string, Rental>();
  const quality = new Map<string, number>();
  for (const row of rows) {
    const transfer = row.coop_kind === 'private_transfer';
    const rent = transfer ? privateTransferRent(row) : monthlyRent(row.price_total);
    if (!rent || !Number.isFinite(row.area_m2) || !Number.isFinite(row.rooms)
        || !/^[a-f0-9]{24}$/.test(String(row._id))) continue;
    // Builder rows can have a null processed_at. Only a recent observation
    // or a positive availability check keeps an older offer discoverable.
    const checked = transfer ? row.transfer_status === 'active' && row.transfer_checked_at
      : ['reachable', 'active'].includes(row.availability_result) && row.availability_checked_at;
    if (!recent(row.processed_at ?? row.first_scraped_at, now) && !recent(checked, now)) continue;
    const builder = !transfer ? sourceKey(row.builder_url) : null;
    const key = builder?.startsWith('gesiba:') ? builder : sourceKey(row.url) ?? builder;
    // Prefer a usable address for a provider unit, then a photo. Keep the oldest on ties.
    const rank = (key?.startsWith('gesiba:') && hasStreet(clean(row.address)) ? 2 : 0) + Number(!!listingPhoto(row));
    if (!key || (quality.get(key) ?? -1) >= rank) continue;
    quality.set(key, rank);
    units.set(key, {
      id: String(row._id), postcode: row.bezirk, transfer,
      provider: transfer ? transferLabel : clean(row.bautraeger) || providerLabel,
      street: transfer ? '' : clean(row.address).replace(/,?\s*\b1\d{3}\s+Wien$/i, '').trim(),
      rent, funds: upfrontContribution(row.own_funds), rooms: row.rooms, area: row.area_m2,
      estimatedFunds: transfer ? estimateLabel(row.contribution_estimate_eur, language) : null,
      originalFunds: transfer ? originalShareLabel(row.original_contribution_eur, language) : null,
      comparableFunds: comparableLabel(row, language),
      extraCosts: moveInCosts(row, language).extra, checked: lastChecked(row, language)?.date,
    });
  }
  return Array.from(units.values()).sort((a, b) => a.rent - b.rent);
}

function clean(value: unknown) {
  return typeof value === 'string' ? value.trim() : '';
}
