import type { Db, Document } from 'mongodb';
import { buyerMail } from './buyer-mail';
import { filtersFromParams } from './filters';
import { eur } from './financing';
import { houseQuery } from './house-query';
import { hash, nonce } from './mcp/access';
import { moveInStatus } from './purchase-tenure';
import { groupBuildings, rankedPurchases } from './ranked-purchases';
import { site, brand } from './site';
import { freshSeconds } from './umland';
import { filterHouses, houseFilters, rankHouses, type StoredHouse } from './vienna-houses';

const viennaDay = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Vienna' });

function identities(row: Document) {
  return [row.home, row.property_id && 'property/' + row.property_id, 'listing/' + row._id]
    .filter(Boolean).map(hash);
}

export async function queueDigest(db: Db, search: Document, now: Date) {
  const { sale } = search;
  const day = viennaDay.format(now);
  if (!sale?.start || sale.day === day || sale.mail) return false;
  const params = new URLSearchParams(search.params);
  const filters = filtersFromParams(params);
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
    const houses = await db.collection<StoredHouse>('vienna_houses').find({
      processed_at: { $gte: +now / 1000 - freshSeconds } }).toArray();
    for (const home of filterHouses(rankHouses(houses), houseFilters(Object.fromEntries(new URLSearchParams(query))))) {
      const keys = [home.url, [home.postcode, home.price_total, Math.round(home.area_m2)].join('/')].map(hash);
      if (!(home.first_scraped_at && home.first_scraped_at > since) || keys.some(k => sent.has(k))) continue;
      lines.push([home.postcode, 'House', eur(home.price_total), home.url].join(' · '));
      ids.push(...keys);
    }
  }
  if (!lines.length) return false;
  const token = nonce();
  const mail = buyerMail(sale.email, brand + ' · New homes for sale',
    ['New matches for ' + search.name, ...lines, 'Stop this alert\n' + site + '/sale-alert#unsubscribe/' + token].join('\n\n'), now);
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
  let count = 0;
  let errors = 0;
  for await (const search of saved.find({ 'sale.start': { $exists: true }, 'sale.day': { $ne: viennaDay.format(now) } })) {
    try { if (await queueDigest(db, search, now)) count++; }
    catch { errors++; }
  }
  if (errors) throw new Error('Failed to prepare ' + errors + ' sale digests');
  return count;
}
