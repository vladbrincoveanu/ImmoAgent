import type { Db, Document } from 'mongodb';
import { buyerMail } from './buyer-mail';
import { filtersFromParams, listingSearch, paramsFromFilters, setWalkParams, type FilterState } from './filters';
import { eur } from './financing';
import { houseQuery } from './house-query';
import { hash, nonce } from './mcp/access';
import { moveInStatus } from './purchase-tenure';
import { groupBuildings, rankedPurchases } from './ranked-purchases';
import { site, brand } from './site';
import { validateDistrict, validateMinScore } from './validators';
import { currentHouses, filterHouses, houseFilters, type House } from './vienna-houses';

export const viennaDay = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Vienna' });
export const viennaHour = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Vienna', hour: '2-digit', hourCycle: 'h23' });

export function identities(row: Document) {
  return [row.home, row.property_id && 'property/' + row.property_id, 'listing/' + row._id]
    .filter(Boolean).map(hash);
}

export const houseIdentities = (home: House) =>
  [home.url, [home.postcode, home.price_total, Math.round(home.area_m2)].join('/')].map(hash);

// Mail can be forwarded, so the link leaves out the buyer's cash, loan and travel details.
export function searchLink(params: URLSearchParams, filters: FilterState) {
  const search = listingSearch(params);
  const saved = paramsFromFilters(filters);
  // Matching also accepts a destination without a name.
  setWalkParams(saved, filters);
  const omitted = [...saved.keys()].some(key => !search.has(key));
  // Matching ignores unreadable values, so a saved search can hold any text. Publish only districts and numbers.
  const districts = filters.district.split(',').map(validateDistrict).filter(Boolean).join(',');
  if (districts) search.set('district', districts);
  else search.delete('district');
  const noHouses = () => houseQuery(filtersFromParams(search)) == null;
  const onlyFlats = filters.homeType !== 'house' && noHouses();
  for (const key of ['min_score', 'max_price', 'min_rooms', 'min_area', 'min_year', 'below_avg_pct']) {
    const text = search.get(key);
    // Flats use a score's leading number, but houses ignore a score with text in it.
    const value = key === 'min_score' && onlyFlats ? validateMinScore(text) : Number(text);
    // Matching ignores zero limits. The dashboard would hide homes over €0 or above the district median.
    if (value > 0 && value < Infinity) search.set(key, String(value));
    else search.delete(key);
  }
  // Even an ignored limit, such as 0% below average, kept houses out of the digest.
  if (onlyFlats && !noHouses()) search.set('type', 'apartment');
  return { url: site + '/dashboard' + (search.size ? '?' + search : ''),
    note: omitted ? 'This link leaves out your private cash, loan or travel settings, so it can show other homes.' : '' };
}

export async function queueDigest(db: Db, search: Document, now: Date) {
  const { sale } = search;
  const day = viennaDay.format(now);
  if (!sale?.start || sale.day === day || sale.mail) return false;
  const params = new URLSearchParams(search.params);
  const filters = filtersFromParams(params);
  const { url, note } = searchLink(params, filters);
  const since = +sale.start / 1000;
  if (!filters.ltv && !filters.showUnfinanceable) params.set('unfinanceable', 'false');
  const matches = filters.homeType === 'house' ? [] : (await rankedPurchases(db, params, {}, { since })).homes;
  const sent = new Set(sale.sent);
  const fresh = matches.filter(row => !identities(row).some(id => sent.has(id)));
  const lines = groupBuildings(fresh).map(row => {
    const price = row.lowest_owner_price == null ? 'Price on request' : eur(row.lowest_owner_price);
    const units = row.unit_count === 1 ? [row] : fresh.filter(home => home.building === row.building);
    const links = units.map(home => [home.price_total == null ? 'Price on request' : eur(home.price_total),
      moveInStatus(home), site + '/dashboard/listings/' + home._id].join(' · '));
    return row.bezirk + ' · ' + (row.unit_count > 1 ? row.unit_count + ' homes from ' + price + '\n' : '') + links.join('\n');
  });
  const ids = fresh.flatMap(identities);
  const query = houseQuery(filters);
  if (query != null) {
    for (const home of filterHouses(await currentHouses(db, +now, filters), houseFilters(Object.fromEntries(new URLSearchParams(query))))) {
      const keys = houseIdentities(home);
      if (!(home.first_scraped_at && home.first_scraped_at > since) || keys.some(k => sent.has(k))) continue;
      lines.push([home.postcode, 'House', eur(home.price_total), home.status, home.url].join(' · '));
      ids.push(...keys);
    }
  }
  if (!lines.length) return false;
  const token = nonce();
  const mail = buyerMail(sale.email, brand + ' · New homes for sale',
    ['New matches for ' + search.name, ...lines, 'Open this search\n' + url + (note && '\n' + note), 'Stop this alert\n' + site + '/sale-alert#unsubscribe/' + token].join('\n\n'), now);
  // One document is both outbox and ledger. A retry or competing scheduler
  // cannot create a second message, and deleting the search cancels its mail.
  const result = await db.collection('saved_searches').updateOne({ _id: search._id,
    'sale.start': sale.start, 'sale.day': { $ne: day }, 'sale.mail': { $exists: false } },
    { $set: { 'sale.mail': mail, 'sale.day': day }, $addToSet: { 'sale.stop': hash(token), 'sale.sent': { $each: ids } } });
  return result.modifiedCount === 1;
}

export async function queueDigests(db: Db, now = new Date()) {
  const saved = db.collection('saved_searches');
  await saved.updateMany({ 'sale.expires': { $lte: now } }, { $unset: { sale: '' } });
  // Queue nothing at night. A mail written then would use up the day's only one
  // and leave homes found later that night for tomorrow.
  if (Number(viennaHour.format(now)) < 7) return 0;
  let count = 0;
  let errors = 0;
  for await (const search of saved.find({ 'sale.start': { $exists: true }, 'sale.day': { $ne: viennaDay.format(now) } })) {
    try { if (await queueDigest(db, search, now)) count++; }
    catch { errors++; }
  }
  if (errors) throw new Error('Failed to prepare ' + errors + ' sale digests');
  return count;
}
