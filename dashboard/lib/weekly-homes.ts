import { ObjectId, type Db, type Document } from 'mongodb';
import { buyerMail } from './buyer-mail';
import { districts } from './district-names';
import { energyGrade } from './energy-grade';
import { filtersFromParams, type FilterState } from './filters';
import { eur } from './financing';
import { houseQuery } from './house-query';
import { listingPhoto } from './listing-photo';
import { hash, nonce } from './mcp/access';
import { moveInStatus } from './purchase-tenure';
import { cityCheck, rankedPurchases, type CityCheck } from './ranked-purchases';
import { houseIdentities, identities, searchLink, viennaDay, viennaHour } from './sale-digest';
import { site } from './site';
import { accounts, type Account } from './user';
import { validateDistrict } from './validators';
import { currentHouses, filterHouses, houseFilters, sortHouses } from './vienna-houses';
import { weeklyMail, type WeeklyHome, type WeeklySection } from './weekly-mail';

const maxHomes = 3;
const maxSearches = 5;
const viennaWeekday = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Vienna', weekday: 'short' });

type Wanted = { name: string; params: Record<string, string>; preferredOnly?: boolean };
// A broad search finds thousands of homes and the email takes three, so describe a home only when its turn comes.
type Candidate = () => { ids: string[]; home: WeeklyHome };

/** What the account asked for: its saved searches, or else homes like the watched ones, or else its preferred areas.
 * The listing history is never read. Its consent covers marks in the results and nothing else. */
async function wanted(db: Db, account: Account, saved: Document[]): Promise<Wanted[]> {
  if (saved.length) return saved.slice(0, maxSearches).map(({ name, params }) => ({ name: String(name), params }));
  const ids = account.watching?.map(home => new ObjectId(home.id)) ?? [];
  const homes = ids.length ? await db.collection('listings').find({ _id: { $in: ids }, price_total: { $gt: 0 }, area_m2: { $gt: 0 } },
    { projection: { bezirk: 1, price_total: 1, area_m2: 1 } }).toArray() : [];
  const district = [...new Set(homes.map(home => validateDistrict(String(home.bezirk))).filter(Boolean))].join(',');
  if (district) return [{ name: 'Like the homes you watch', params: { type: 'apartment', district,
    max_price: String(Math.round(Math.max(...homes.map(home => home.price_total)) * 1.1)),
    min_area: String(Math.floor(Math.min(...homes.map(home => home.area_m2)) * 0.9)) } }];
  const { districts: areas, graetzl } = account.ranking ?? {};
  return Object.keys({ ...areas, ...graetzl }).length ? [{ name: 'In the areas you prefer', params: { type: 'apartment' }, preferredOnly: true }] : [];
}

// A stored photo can be a path on this site, which means nothing in an inbox.
const photo = (row: Document) => { const src = listingPhoto(row); return src && URL.canParse(src, site) ? new URL(src, site).href : null; };
const place = (postcode: string) => [postcode, districts[Number(postcode?.slice(1, 3)) - 1]].filter(Boolean).join(' ');

async function houses(db: Db, filters: FilterState, now: Date): Promise<Candidate[]> {
  const query = houseQuery(filters);
  if (query == null) return [];
  const { sort, ...rest } = Object.fromEntries(new URLSearchParams(query));
  return sortHouses(filterHouses(await currentHouses(db, +now, filters), houseFilters(rest)), sort).map(house => () => ({
    ids: houseIdentities(house),
    home: { title: house.title, place: place(house.postcode), url: house.url, photo: photo(house), price: house.price_total,
      area: house.area_m2, rooms: house.rooms, change: null, facts: ['House', house.status ?? ''].filter(Boolean) },
  }));
}

async function flats(db: Db, params: URLSearchParams, filters: FilterState, account: Account, check: CityCheck, preferredOnly = false): Promise<Candidate[]> {
  if (!filters.ltv && !filters.showUnfinanceable) params.set('unfinanceable', 'false');
  const { rows } = await rankedPurchases(db, params, account.ranking, { cityCheck: check });
  // With three places, leave out a home whose price or use needs an explanation first.
  // An area without a choice counts as 8 of 15.
  return rows.filter(row => (!preferredOnly || row.ranking.preference > 8) && row.price_total > 0 && row.package_eur !== null && !row.price_warning && !row.guide_price && !row.not_a_home).map(row => () => ({
    // One flat stands for its building, so next week's email doesn't bring its neighbour.
    ids: [...identities(row), ...(row.building ? [hash('building/' + row.building)] : [])],
    home: { title: String(row.title), place: place(row.bezirk), url: site + '/dashboard/listings/' + row._id, photo: photo(row),
      price: row.price_total, area: row.area_m2, rooms: row.rooms ?? null, change: row.price_vs_avg_pct ?? null,
      facts: [row.score != null && 'Score ' + Math.round(row.score) + ' / 100',
        row.ubahn_walk_minutes != null && row.ubahn_walk_minutes + ' min walk to the U-Bahn',
        energyGrade(row) && 'HWB ' + energyGrade(row), moveInStatus(row), row.commission_free && 'No buyer commission',
        row.package_eur > row.price_total && eur(row.package_eur) + ' with required extras, before fees',
        row.building_loan_eur_month && 'Building loan adds ' + eur(row.building_loan_eur_month) + ' a month',
        row.unit_count > 1 && row.unit_count + ' matching flats in this building'].filter((fact): fact is string => !!fact) },
  }));
}

async function pick(db: Db, account: Account, now: Date, check: CityCheck) {
  const saved = await db.collection('saved_searches').find({ user_id: account._id, 'params.genossenschaft': { $ne: 'true' } })
    .sort({ created_at: -1 }).toArray();
  // Skip homes from earlier weeks, from the daily sale alerts and on the watchlist, which has its own emails.
  const seen = new Set<string>([...(account.weekly?.sent ?? []), ...saved.flatMap(search => search.sale?.sent ?? []),
    ...(account.watching ?? []).map(home => hash('listing/' + home.id))]);
  const lists: { section: WeeklySection; queue: Iterator<Candidate> }[] = [];
  for (const { name, params, preferredOnly } of await wanted(db, account, saved)) {
    const search = new URLSearchParams(params);
    const filters = filtersFromParams(search);
    const section = { name, ...searchLink(search, filters), homes: [] };
    // Houses have no score to compare, so a search for both starts with the flats.
    lists.push({ section, queue: [...filters.homeType === 'house' ? [] : await flats(db, search, filters, account, check, preferredOnly),
      ...await houses(db, filters, now)].values() });
  }
  const ids: string[] = [];
  // Take the best new home of each search in turn, so that one broad search can't fill the email.
  for (let count = 0, found = true; found && count < maxHomes;) {
    found = false;
    for (const { section, queue } of lists) {
      if (count >= maxHomes) break;
      let next: ReturnType<Candidate> | undefined = queue.next().value?.();
      while (next?.ids.some(id => seen.has(id))) next = queue.next().value?.();
      if (!next) continue;
      next.ids.forEach(id => seen.add(id));
      ids.push(...next.ids);
      section.homes.push(next.home);
      count++;
      found = true;
    }
  }
  return { ids, sections: lists.map(list => list.section).filter(section => section.homes.length) };
}

async function queueWeeklyMail(db: Db, account: Account, now: Date, check: CityCheck) {
  const day = viennaDay.format(now);
  const { ids, sections } = await pick(db, account, now, check);
  if (!sections.length) return false;
  const token = nonce();
  const unsubscribe = site + '/api/weekly-email?stop=' + token;
  const { subject, html, text } = weeklyMail(account.name, sections, unsubscribe);
  // The account is both outbox and ledger, as in sale-digest.ts. Switching the email off or deleting the account cancels it.
  // An email that could not be delivered for a week is out of date, so the new one replaces it.
  const result = await accounts(db).updateOne({ _id: account._id, 'weekly.start': account.weekly!.start,
    'weekly.day': { $ne: day } },
    { $set: { 'weekly.mail': { ...buyerMail(account.email, subject, text, now), html, unsubscribe }, 'weekly.day': day },
      $addToSet: { 'weekly.stop': hash(token), 'weekly.sent': { $each: ids } } });
  return result.modifiedCount === 1;
}

/** Thursdays from 07:00, in time to arrange a viewing for the weekend. Later runs that day only fill gaps. */
export async function queueWeeklyMails(db: Db, now = new Date()) {
  if (viennaWeekday.format(now) !== 'Thu' || Number(viennaHour.format(now)) < 7) return 0;
  const check = cityCheck(db);
  let count = 0;
  let errors = 0;
  for await (const account of accounts(db).find({ 'weekly.start': { $exists: true }, 'weekly.day': { $ne: viennaDay.format(now) } },
    { projection: { sessions: 0, recent: 0 } })) {
    try { if (await queueWeeklyMail(db, account, now, check)) count++; }
    catch { errors++; }
  }
  if (errors) throw new Error('Failed to prepare ' + errors + ' weekly emails');
  return count;
}
