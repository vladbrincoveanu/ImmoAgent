import { createHash } from 'node:crypto';
import { ObjectId, type Db, type Document } from 'mongodb';
import { listingLocation } from './listing-location';
import { validateDistrict, validateMinScore, validateSort } from './validators';
import { areaPreference, purchaseScorer, total, type RankingPreferences, type Ranking } from './purchase-ranking';
import { copyRevision, currentPurchase, livingAreaStages, ordinarySale, termsRevision } from './purchase-quality';
import { plausiblePurchaseRate } from './purchase-listing-query';
import { packageStages } from './purchase-package';
import { districts, preparedMarkets, publishMarkets, UNKNOWN_DISTRICT, type Market } from './ranking-snapshot';
import { priceCheck, type PriceContext } from './price-check';
import { dayOf, distribution, type DistrictPrices } from './market-history';
import { buildingKey, buyerAd, distinctHomes, distinctiveHeadline, earliest, earliestSeen, headline, mergeCopies, pastSightings, rankingInput, reconciledLifts, relistKey } from './purchase-homes';
import { floorWords, withoutLiftClaim } from './ad-facts';
import { ACTIVE_LISTING_QUERY } from './listing-queries';
import { listingPhoto } from './listing-photo';
import { purchaseChecks } from './default-tab-cache';
import { BUYER_VERSION } from './dashboard-snapshot';
import { filtersFromParams } from './filters';
import { selectedSources } from './utils';
import { energyGrade, ENERGY_GRADES, energyGradeParam } from './energy-grade';
import { buyerFinancing, financingParams } from './financing';
import { freeListings } from './site';
import { walkLimit } from './walk-limit';

const fields = ('unit_number url description purchase_description special_features available_from first_seen_at ' +
  'property_id title address bezirk parent_project_id source_enum source price_total price_on_request area_m2 ' +
  'rooms property_type floor floor_level year_built condition building_condition balcony_terrace free_area_m2 garden lift_present ' +
  'availability_status ownership leasehold required_work_eur work_required parking_included compulsory_parking_eur ' +
  'sonderumlage_risk unresolved_costs environmental_evidence coordinates coordinate_source processed_at ' +
  'image_url minio_image_path price_history first_scraped_at first_seen_estimated url_is_valid estimated_down_pct estimated_down_pct_kimv ' +
  'estimated_equity_eur bank_score_confidence school_walk_minutes ubahn_walk_source ubahn_walk_minutes energy_class hwb_value hwb_class_verified ' +
  'maklerprovision_pct is_provisionsfrei betriebskosten betriebskosten_estimated ruecklage_eur_month monthly_charges_eur heating heating_type ' +
  'terms_revision owner_parking_candidate parking_treatment parking_eur stated_package_eur package_eur').split(' ');
export const listingProjection = { $project: Object.fromEntries(fields.map(field => [field, 1])) };

export function districtStages(postcode: string | null) {
  if (!postcode) return [];
  const n = Number(postcode.slice(1, 3));
  const alias = new RegExp(`^\\s*(?:${postcode}|${n}|${postcode.slice(1, 3)})\\s*$`);
  return [{ $match: { bezirk: { $in: [Number(postcode), n, alias] } } }];
}

// Withdrawn ads only date a home. Read the parts of their text that name a unit or a floor, not the whole ad.
const unitMentions = new RegExp(String.raw`(?:(?:ab dem |ab |bis zum |vom )?\b(?:\d{1,2}\.\s*(?:und|bis|oder|[-–/&+])\s*)?\d{1,2}\.\s*(?:liftstock|stock(?:werk)?|obergescho(?:ss|ß)|og|etage)\b` +
  String.raw`|\bEG\s*\+\s*\d{1,2}\.\s*OG\b|\b(?:liegt|befindet sich|wohnung) im erdgescho(?:ss|ß)` +
  String.raw`|\b(?:top|stiege|stg|trakt|flügel)\.?\s*(?:nr\.?\s*)?[:.-]?\s*\w+(?:\s*-?\s*zi\w*)?|${floorWords})`, 'i');
const mentions = (field: string) => ({ $map: { in: '$$this.match', input: { $regexFindAll: { regex: unitMentions,
  input: { $convert: { input: '$' + field, to: 'string', onNull: '', onError: '' } } } } } });
const pastProjection = { $project: { ...Object.fromEntries(('unit_number title address bezirk parent_project_id source_enum source ' +
  'price_total area_m2 rooms floor floor_level coordinates coordinate_source first_scraped_at first_seen_at processed_at ' +
  'price_history.date price_history.recorded_at').split(' ').map(field => [field, 1])),
  description: mentions('description'), purchase_description: mentions('purchase_description') } };

// The homes behind every district price: the cards, the detail page, the map and the trend.
const comparable = (row: Document) => !row.price_on_request && row.price_total > 0 && !row.price_excluded && row.bezirk;

function marketPrices(rows: Document[]): PriceContext {
  const valid = rows.filter(comparable);
  const projects = new Map<string, Document[]>();
  // A repeated project ask is a warning even if the second flat is let.
  // Exclude such flats from the numerical reference distribution below.
  for (const row of rows) {
    if (!row.building || row.price_on_request || !(row.price_total > 0)) continue;
    const key = row.building + '/' + row.price_total;
    if (!projects.has(key)) projects.set(key, []);
    projects.get(key)!.push(row);
  }
  const rates = distribution(valid.map(x => x.price_total / x.area_m2));
  return {
    zones: !rates.n ? [] : [{ _id: valid[0].bezirk, n: rates.n, median_m2: rates.median!,
      lower: rates.p25!, upper: rates.p75! }],
    projects: [...projects.values()].flatMap(ads => {
      const sizes = ads.map(x => x.area_m2);
      return Math.max(...sizes) >= Math.min(...sizes) * 1.05 ? [{ ids: ads.map(x => x._id) }] : [];
    }),
  };
}

function districtMatch(district: string) {
  return district === UNKNOWN_DISTRICT
    ? [{ $match: { $nor: districts.flatMap(d => districtStages(d === UNKNOWN_DISTRICT ? null : d).map(s => s.$match)) } }]
    : districtStages(district);
}

const copyFields = ('_id terms_revision lift_present property_id home building entrance unit_number staircase title address bezirk rooms area_m2 ' +
  'price_total floor floor_level source source_enum').split(' ');

// Compare the buyer facts parsed from the original ad, before linking. Even moving a lift
// sentence can change the interpretation of a nearby price, parking clause or tenancy.
function saleRevisions(row: Document) {
  const { title, description, purchase_description, home, lift_present, terms_revision, copy_revision,
    processed_at, first_scraped_at, first_seen_at, ...facts } = row;
  // A publisher can insert a whole sentence or just a phrase. Compare both readings
  // without discarding amounts or persisting either description in the snapshot.
  const descriptions = [title ?? '', description ?? '', purchase_description ?? ''];
  if (descriptions.some(value => typeof value !== 'string')) return [];
  // A headline may gain a full stop or exclamation mark with the new phrase.
  descriptions[0] = descriptions[0].trimEnd().replace(/[.!?]+$/, '');
  const prose = descriptions.map((value: string) => value.split(/(?<=[.!?;|\n])/)
    .map(s => s.trim().replace(/[ \t\u00a0\u202f]+/g, ' ')).filter(Boolean)
    .map(text => ({ text, rest: withoutLiftClaim(text) })));
  const inline = (keepComma: boolean) => prose.map(lines => lines.map(({ text, rest }) =>
    keepComma && text !== rest && text.includes(',') ? withoutLiftClaim(text, true) : rest).filter(Boolean));
  const standalone = prose.map(lines => lines.filter(({ text, rest }) => text === rest || /\d/.test(text)).map(({ text }) => text));
  // An unnumbered ad's home key embeds the raw title. Compare its inputs instead,
  // using the same headline as the portal match and keeping all other buyer facts.
  const terms = createHash('sha256').update(JSON.stringify([headline(title), Object.entries(facts).sort(([a], [b]) => a.localeCompare(b))]));
  return [...new Set([JSON.stringify(standalone), JSON.stringify(inline(false)), JSON.stringify(inline(true))])]
    .map(text => terms.copy().update(text).digest('base64url'));
}

// The full and the small reload both read ads here and link them in linkAds, so their rules cannot differ.
async function currentAds(db: Db, district: string | null, signal: AbortSignal, only?: Document, snapshot?: Document[]) {
  const ads = await db.collection('listings').aggregate([...(only ? [{ $match: only }] : []), ...(district ? districtMatch(district) : []),
    { $match: { ...currentPurchase(), area_m2: { $gt: 0 } } },
    { $set: { terms_revision: termsRevision, ...(snapshot && { copy_revision: copyRevision }) } }, ...livingAreaStages, ...packageStages(),
    { $project: { ...listingProjection.$project, ...(snapshot && { copy_revision: 1 }) } }], { signal, batchSize: 500 }).toArray();
  return ads.map(ad => {
    const row = buyerAd(ad);
    row._id = String(ad._id);
    snapshot?.push({ ...Object.fromEntries(copyFields.map(field => [field, row[field]])),
      revision: row.copy_revision, sale: saleRevisions(row) });
    delete row.copy_revision;
    // Never persist ad bodies, agent contact information or galleries in a snapshot.
    for (const field of ['description', 'purchase_description', 'special_features']) delete row[field];
    return row;
  });
}

async function linkAds(db: Db, district: string, ads: Document[], signal: AbortSignal, detailId?: string) {
  const ids = [...new Set(ads.map(ad => ad.property_id).filter(Boolean))];
  // Withdrawn copies can establish age, never current prices or availability.
  // A reload for one home keeps the date from the prepared ranking instead of reading them again.
  const past = detailId ? [] : await db.collection('listings').aggregate([...districtMatch(district), { $match: { $and: [ordinarySale, { $nor: [currentPurchase()] }],
    area_m2: { $gt: 0 } } }, ...livingAreaStages, pastProjection], { signal, batchSize: 500 }).toArray();
  const first = pastSightings(past.map(ad => ({ ...ad, description: ad.description?.join('\n'),
    purchase_description: ad.purchase_description?.join('\n') || undefined })));
  if (ids.length) {
    const peers = await db.collection('listings').find({ ...ordinarySale, property_id: { $in: ids } }, { signal, projection: {
      property_id: 1, first_scraped_at: 1, first_seen_at: 1, processed_at: 1, 'price_history.date': 1, 'price_history.recorded_at': 1,
    } }).toArray();
    for (const peer of peers) {
      const date = earliestSeen(peer);
      if (date) first.set(peer.property_id, Math.min(date, first.get(peer.property_id) ?? Infinity));
    }
  }
  return mergeCopies(ads, first, { detailId }).filter(searchable);
}

const searchable = (row: Document) => !row.is_auction && !row.investor_only &&
  (row.price_on_request ? row.price_total == null : plausiblePurchaseRate(row.price_total / row.area_m2));

// Score only the fresh rows. Prepared rows belong to the shared market and must not change.
function assess(rows: Document[], fresh = rows): PriceContext {
  const homes = distinctHomes(rows);
  const score = purchaseScorer(homes);
  for (const row of fresh) row.ranking = score(row);
  return marketPrices(homes);
}

export async function loadMarket(db: Db, district: string, signal: AbortSignal, detailId?: string): Promise<Market> {
  const ads: Document[] = [];
  const current = await currentAds(db, district, signal, undefined, ads);
  const rows = await linkAds(db, district, current, signal, detailId);
  return { rows, prices: assess(rows), ads };
}

const linkFields = Object.fromEntries('title address bezirk coordinates coordinate_source parent_project_id source_enum source'
  .split(' ').map(field => [field, 1]));
// A missing staircase can link two ads, so compare doors without it.
const door = (home: string) => home.split('/stiege/')[0];

// Current ads that the ranking does not hold with these terms: new, edited, relisted or no longer reserved, and
// auctions or investor offers it left out. No timestamp covers them all, as a price check or a lifted reservation
// keeps processed_at. For the district, only IDs, revisions and project IDs leave the database, never ad text.
async function changedAds(db: Db, district: string, market: Market, signal: AbortSignal) {
  const listings = db.collection('listings');
  // Without the limit, which is never reached, MongoDB can pick the processed_at index and read every ad in Vienna.
  const [live] = await listings.aggregate([...districtMatch(district), { $limit: 1e6 },
    { $match: { ...currentPurchase(), area_m2: { $gt: 0 } } },
    { $group: { _id: null, ids: { $push: '$_id' }, revisions: { $push: termsRevision.$toString },
      projects: { $push: { $ifNull: ['$parent_project_id', null] } } } }], { signal }).toArray();
  const known = new Map(market.rows.flatMap(copies).map(copy => [copy._id, copy.terms_revision]));
  // The revision omits the project. A copy without a row of its own has no project to compare, so it counts as changed.
  const projects = new Map(market.rows.map(row => [row._id, row.parent_project_id ?? null]));
  const changed = (live?.ids ?? []).filter((id: ObjectId, i: number) =>
    known.get(String(id)) !== String(live.revisions[i]) || projects.get(String(id)) !== live.projects[i]);
  return listings.find({ _id: { $in: changed } }, { signal, projection: linkFields }).toArray();
}

// A shared headline can date a relisted home, or link an ad that omits the house number. Every such rule in
// mergeCopies also needs the same rooms and size. Two more ads can make a match ambiguous, so read all of them.
const headlineKey = (ad: Document) => relistKey(ad) || distinctiveHeadline(ad.title)
  ? JSON.stringify([headline(ad.title), ad.rooms, ad.area_m2]) : null;

// Read again only the ads that can describe the opened home: its linked copies, ads with the same property ID,
// and changed or prepared ads that share its door, building or title. The other homes stay as prepared.
// Return nothing if this does not find every copy within three rounds.
async function reloadLinked(db: Db, district: string, market: Market, opened: Document, linked: Document, signal: AbortSignal) {
  if (district === UNKNOWN_DISTRICT) return;
  const id = String(opened._id);
  const ids = new Set<string>([id, ...copies(linked).map(copy => copy._id)]);
  const properties = new Set<string>(opened.property_id ? [opened.property_id] : []);
  const homes = new Set<string>();
  const headlines = new Set<string | null>();
  const ads = new Map<string, Document>();
  const candidates = new Set<string>();
  const asked = new Set<string>();
  const sized = new Set<string>();
  const sizes: Document[] = [];
  let changed: Document[] = [];
  for (let round = 0; ; round++) {
    const _id = [...new Set([...ids, ...candidates])].filter(x => !asked.has(x) && !ads.has(x));
    const property_id = [...properties].filter(x => !asked.has('property/' + x));
    if (!_id.length && !property_id.length) break;
    if (round === 3) return;
    const [found, differing] = await Promise.all([
      currentAds(db, district, signal, { $or: [{ _id: { $in: _id.map(x => new ObjectId(x)) } }, { property_id: { $in: property_id } }] }),
      round ? changed : changedAds(db, district, market, signal),
    ]);
    changed = differing;
    _id.forEach(x => asked.add(x));
    property_id.forEach(x => asked.add('property/' + x));
    for (const ad of found) ads.set(ad._id, ad);
    for (let size = 0; size !== ids.size + properties.size + homes.size + headlines.size;) {
      size = ids.size + properties.size + homes.size + headlines.size;
      for (const ad of ads.values()) {
        const key = headlineKey(ad);
        if (!ids.has(ad._id) && !properties.has(ad.property_id) && !homes.has(door(ad.home)) && !headlines.has(key)) continue;
        if (key) headlines.add(key);
        ids.add(ad._id);
        homes.add(door(ad.home));
        if (ad.property_id) properties.add(ad.property_id);
      }
      for (const row of market.rows) {
        if (homes.has(door(row.home)) || copies(row).some(copy => ids.has(copy._id))) copies(row).forEach(copy => ids.add(copy._id));
      }
    }
    // Without a shared property ID, only ads in the same building or with the same title can link.
    const own = [...ads.values()].filter(ad => ids.has(ad._id));
    const buildings = new Set(own.map(ad => ad.building).filter(Boolean));
    const titles = new Set(own.map(ad => headline(ad.title)));
    const areas = new Set(own.map(ad => ad.area_m2));
    for (const ad of changed) {
      if (buildings.has(buildingKey(rankingInput(ad))) || titles.has(headline(ad.title))) candidates.add(String(ad._id));
    }
    // The revision omits rooms, floor and corrections to the size. The first two only link ads of the same size,
    // so read the current sizes first. A large building has too many ads to read them all in full.
    const near = market.rows.filter(row => buildings.has(row.building) || titles.has(headline(row.title)))
      .flatMap(copies).map(copy => copy._id).filter(x => !ads.has(x) && !candidates.has(x) && !sized.has(x));
    near.forEach(x => sized.add(x));
    if (near.length) sizes.push(...await db.collection('listings').aggregate([{ $match: { _id: { $in: near.map(x => new ObjectId(x)) } } },
      ...livingAreaStages, { $project: { area_m2: 1 } }], { signal }).toArray());
    for (const ad of sizes) if (areas.has(ad.area_m2)) candidates.add(String(ad._id));
  }
  const fresh = await linkAds(db, district, [...ads.values()].filter(ad => ids.has(ad._id)), signal, id);
  const rows = [...market.rows.filter(row => !copies(row).some(copy => ids.has(copy._id))), ...fresh];
  return { rows, prices: assess(rows, fresh) };
}

// Compare the district against the ranking. Read only new and changed ads and those in `reread` in full.
async function liveCopies(db: Db, district: string, { ads = [] }: Market, reread?: string[]) {
  const signal = AbortSignal.timeout(15_000);
  const ids = new Set<string>();
  const [live] = await db.collection('listings').aggregate([...districtMatch(district), { $limit: 1e6 },
    { $match: { ...currentPurchase(), area_m2: { $gt: 0 } } },
    { $group: { _id: null, ids: { $push: '$_id' }, copies: { $push: copyRevision.$toString } } }], { signal }).toArray();
  const revisions = new Map<string, string>((live?.ids ?? []).map((id: ObjectId, i: number) => [String(id), String(live.copies[i])]));
  const known = new Map(ads.map(ad => [ad._id, ad.revision]));
  reread?.forEach(id => ids.add(id));
  for (const [id, revision] of revisions) if (known.get(id) !== revision) ids.add(id);
  const current = ads.filter(ad => revisions.has(ad._id));
  if (!reread && !ids.size && current.length === ads.length) return;
  const fresh = ids.size ? await currentAds(db, district, signal, { _id: { $in: [...ids].map(id => new ObjectId(id)) } }) : [];
  return [...current.filter(ad => !ids.has(ad._id)), ...fresh];
}

// A change also affects the homes that compare against this one. The scorer
// groups homes by district and room count. Never write into the shared ranking.
function withCurrentLifts(market: Market, lifts: Map<string, boolean | null>, changed: Document[] = []) {
  const rooms = new Set(changed.map(row => row.rooms));
  for (const row of market.rows) {
    if (lifts.has(row._id) && lifts.get(row._id) !== row.lift_present) rooms.add(row.rooms);
  }
  if (!rooms.size) return market;
  // A withdrawn ad must not represent its still-active sibling in distinctHomes.
  const rows = market.rows.filter(row => lifts.has(row._id)).map(row => rooms.has(row.rooms)
    ? { ...row, lift_present: lifts.get(row._id) } : row);
  return { ...market, rows, prices: assess(rows, rows.filter(row => rooms.has(row.rooms))) };
}

export const publishRankings = (db: Db) => publishMarkets(db, loadMarket);
export const warmRankings = (db: Db) => preparedMarkets(db, districts, loadMarket);

export async function districtMedians(db: Db): Promise<DistrictPrices | undefined> {
  const names = districts.filter(name => name !== UNKNOWN_DISTRICT);
  const markets = await preparedMarkets(db, names, loadMarket);
  return names.map((id, i) => {
    const zone = markets[i].prices.zones?.find(zone => zone._id === id);
    return { id, live: { n: zone?.n ?? 0, median: zone?.median_m2 ?? null } };
  });
}

/** Median asking price per m² of today's homes, by the month each was first advertised, over the last year. */
export async function districtTrend(db: Db, district: string) {
  const [market] = await preparedMarkets(db, [district], loadMarket);
  const since = Date.now() - 365 * 86400000;
  const months = new Map<string, number[]>();
  for (const home of distinctHomes(market.rows)) {
    const seen = home.first_scraped_at * 1000;
    if (!comparable(home) || !(seen >= since)) continue;
    const month = dayOf(seen).slice(0, 7);
    months.set(month, [...months.get(month) ?? [], home.price_total / home.area_m2]);
  }
  return [...months].sort().map(([ym, rates]) => ({ ym, median_per_m2: Math.round(distribution(rates).median!), count: rates.length }));
}

function personalRanking(row: Document, market: Market, preferences: RankingPreferences): Ranking {
  const address = preferences.addresses?.[row._id];
  const base: Ranking = row.ranking;
  if (address || !base) return purchaseScorer(distinctHomes(market.rows), preferences)(rankingInput(row, address));
  const { preference, exception } = areaPreference(preferences, row.bezirk, base.graetzlId);
  if (preference === base.preference) return base;
  const delta = (preference ?? 0) - (base.preference ?? 0);
  return { ...base, preference, preferenceSource: exception != null ? 'Grätzl' : 'District',
    earned: base.earned + delta, location: base.location + delta, score: total(base.earned + delta + base.fixed) };
}

export async function listingAssessment(db: Db, ad: Document, preferences: RankingPreferences = {}) {
  const current = buyerAd(ad);
  const district = current.bezirk ?? UNKNOWN_DISTRICT;
  const [ranked] = await preparedMarkets(db, [district], loadMarket);
  const id = String(ad._id);
  const byId = (row: Document) => row._id === id;
  const original = ranked.rows.find(byId);
  const linked = original ?? ranked.rows.find(row => row.linked_terms?.some(byId));
  const known = linked ?? ranked.rows.find(row => row.home === current.home);
  const rebuild = linked?.linked_terms && (!original || original.processed_at !== current.processed_at ||
    !unchanged(linked, await currentIds(db, [linked])));
  // Searches leave out some copies, such as investor offers. Those have no row but still count here.
  const reread = [id, ...linked ? copies(linked).map(copy => copy._id) : []];
  // A live market already has the initial copies. A later reload must check again in either mode.
  const ads = process.env.VERCEL || process.env.PREPARED_PURCHASES
    ? await liveCopies(db, district, ranked, rebuild ? undefined : reread) : ranked.ads;
  let lifts = reconciledLifts(ads ?? []);
  let market = ads ? await currentMarket(db, ranked, ads, lifts) : ranked;
  if (rebuild) {
    // Reassess the requested ID even if a newer duplicate now represents the unit.
    const signal = AbortSignal.timeout(30_000);
    market = await reloadLinked(db, district, market, ad, linked!, signal) ?? await loadMarket(db, district, signal, id);
    // A publisher may have changed a claim during the reload. Never reapply the earlier lift.
    lifts = reconciledLifts(await liveCopies(db, district, ranked, reread) ?? []);
    market = withCurrentLifts(market, lifts);
  }
  const prepared = market.rows.find(byId);
  // The live reload can observe a rescrape after the initial detail read.
  const usePrepared = prepared && (rebuild ? prepared.processed_at >= current.processed_at
    : prepared.processed_at === current.processed_at && prepared.terms_revision === current.terms_revision);
  const row = usePrepared ? { ...current, ...prepared } : current;
  if (lifts.has(id) && lifts.get(id) !== row.lift_present) {
    row.lift_present = lifts.get(id);
    // The comparison depends on the lift, so score the home again.
    delete row.ranking;
  }
  // An ad refreshed since the last ranking is as old as the home was then.
  row.first_scraped_at = earliest(row.first_scraped_at, known?.first_scraped_at);
  return { row, market, ranking: personalRanking(row, market, preferences), check: priceCheck(market.prices)(row) };
}

export async function listingRanking(db: Db, ad: Document, preferences: RankingPreferences = {}) {
  return (await listingAssessment(db, ad, preferences)).ranking;
}

export function routedMinutes(ranking?: Ranking) {
  const minutes = ranking?.access.find(route => route.kind === 'metro')?.minutes;
  return minutes == null ? null : Math.max(1, Math.round(minutes));
}

export function publicScore(ranking: Ranking) {
  return ranking.value.points == null && !ranking.access.some(r => r.points != null) ? null : ranking.score;
}

// Checking compact IDs in parallel keeps sold, stale or repriced homes out
// even when a refresh failed. A changed ask must be assessed again before use.
function copies(row: Document): Document[] {
  return row.linked_terms ?? [row];
}

function unchanged(row: Document, live: Map<string, string>) {
  return copies(row).every(copy => live.has(copy._id) && live.get(copy._id) === copy.terms_revision);
}

async function currentIds(db: Db, matches: Document[]) {
  const rows = [...new Set(matches.flatMap(copies).map(row => row._id))];
  const size = Math.max(1, Math.ceil(rows.length / 12));
  const batches = [];
  for (let i = 0; i < rows.length; i += size) {
    const chunk = rows.slice(i, i + size);
    batches.push(db.collection('listings').aggregate<{ ids: ObjectId[]; revisions: string[] }>([
      { $match: { _id: { $in: chunk.map(id => new ObjectId(id)) }, ...currentPurchase() } },
      { $group: { _id: null, ids: { $push: '$_id' }, revisions: { $push: termsRevision } } },
    ], { timeoutMS: 15000 }).toArray());
  }
  return new Map((await Promise.all(batches)).flat().flatMap(part =>
    part.ids.map((id, i) => [String(id), part.revisions[i]] as const)));
}

// Check the publisher's own terms before borrowing facts from another copy.
async function recheckCopies(db: Db, markets: Market[], expected: Map<string, string>) {
  const known = new Map(markets.flatMap(m => m.ads ?? []).filter(ad => expected.has(ad._id)).map(ad => [ad._id, ad.sale]));
  const fresh: Document[] = [];
  const ads = await currentAds(db, null, AbortSignal.timeout(15_000),
    { _id: { $in: [...expected.keys()].map(id => new ObjectId(id)) } }, fresh);
  const same = new Set(fresh.filter(ad => ad.sale.some((key: string) => known.get(ad._id)?.includes(key))).map(ad => ad._id));
  const verified = new Set(ads.filter(ad => ad.terms_revision === expected.get(ad._id) || same.has(ad._id)).map(ad => ad._id));
  return { ads, verified };
}

// A withdrawal can resolve an ambiguous match. Include possible links even if mergeCopies
// couldn't join the ads when the ranking was published. Only mergeCopies decides what links.
function possibleCopies(ads: Document[]) {
  const groups = new Map<string, string[]>();
  const add = (key: string, id: string) => {
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key)!.push(id);
  };
  for (const ad of ads) {
    add(door(ad.home), ad._id);
    if (ad.property_id && ad.home !== 'property/' + ad.property_id) add('property/' + ad.property_id, ad._id);
    const key = headlineKey(ad);
    if (key) add('headline/' + key, ad._id);
  }
  return [...groups.values()].filter(group => group.length > 1);
}

async function currentMarkets(db: Db, names: string[], markets: Market[]) {
  if (!process.env.VERCEL && !process.env.PREPARED_PURCHASES) return markets;
  return Promise.all(markets.map(async (market, i) => {
    if (!market.rows.length && !market.ads?.length) return market;
    const ads = await liveCopies(db, names[i], market);
    return ads ? currentMarket(db, market, ads) : market;
  }));
}

// Search and detail need the same comparable homes even when all surviving lift claims agree.
async function currentMarket(db: Db, market: Market, liveAds: Document[], lifts = reconciledLifts(liveAds)) {
  if (!market.ads || market.ads.every(ad => lifts.has(ad._id))) return withCurrentLifts(market, lifts);
  const groups = possibleCopies(market.ads);
  const ids = [...new Set(groups.flat().filter(id => !lifts.has(id)))];
  // A reserved or stale ad still vetoes the old offer. Only a removal releases its siblings.
  const [active] = ids.length ? await db.collection('listings').aggregate([
    { $match: { _id: { $in: ids.map(id => new ObjectId(id)) }, ...ACTIVE_LISTING_QUERY } },
    { $group: { _id: null, ids: { $push: '$_id' } } },
  ], { timeoutMS: 15000 }).toArray() : [];
  const live = new Set<string>((active?.ids ?? []).map(String));
  const withdrawn = new Set(ids.filter(id => !live.has(id)));
  if (!withdrawn.size) return withCurrentLifts(market, lifts);
  const candidates = groups.concat(possibleCopies(liveAds));
  const affected = new Set(withdrawn);
  for (let size = 0; size !== affected.size;) {
    size = affected.size;
    for (const group of candidates) if (group.some(id => affected.has(id))) group.forEach(id => affected.add(id));
  }
  const expected = new Map(market.ads.map(ad => [ad._id, ad.terms_revision]));
  const remaining = new Map([...affected].filter(id => !withdrawn.has(id)).map(id => [id, expected.get(id)]));
  const { ads, verified } = await recheckCopies(db, [market], remaining);
  const blocked = new Set([...remaining.keys()].filter(id => expected.has(id) && !verified.has(id)));
  const byId = new Map(ads.map(ad => [ad._id, ad]));
  for (const row of market.rows) {
    if (!affected.has(row._id)) continue;
    const invalidate = copies(row).some(copy => blocked.has(copy._id));
    for (const copy of copies(row)) {
      if (invalidate) blocked.add(copy._id);
      const ad = byId.get(copy._id);
      if (ad) ad.first_scraped_at = earliest(ad.first_scraped_at, row.first_scraped_at);
    }
  }
  // A changed offer vetoes both its former and its newly identified copies.
  const rebuilt = mergeCopies(ads, undefined, { eligible: id => expected.has(id) }).filter(row => searchable(row) &&
    copies(row).every(copy => !blocked.has(copy._id)));
  const removed = market.rows.filter(row => affected.has(row._id));
  const rows = [...market.rows.filter(row => !affected.has(row._id)), ...rebuilt];
  return withCurrentLifts({ ...market, rows }, lifts, removed.concat(rebuilt));
}

async function changedIds(db: Db, rows: Document[], markets: Market[]) {
  const live = await currentIds(db, rows);
  // Only reread edited copies. A lift-only change can keep its ranking, but a missing ad
  // or a change to any other buyer fact still withholds every copy of the home.
  const edited = new Map(rows.flatMap(copies).filter(c => live.has(c._id) && live.get(c._id) !== c.terms_revision)
    .map(c => [c._id, c.terms_revision]));
  if (edited.size) {
    const { verified } = await recheckCopies(db, markets, edited);
    for (const id of verified) live.set(id, edited.get(id)!);
  }
  return new Set(rows.filter(row => !unchanged(row, live)).map(row => row._id as string));
}

const generations = new WeakMap<Market, string>();
// Only districts rebuilt after a withdrawal need a new fingerprint between ranking updates.
function marketGeneration(market: Market) {
  let generation = generations.get(market);
  if (!generation) {
    generation = createHash('sha256').update(JSON.stringify(market.rows.flatMap(copies).map(copy => [copy._id, copy.terms_revision]))).digest('hex');
    generations.set(market, generation);
  }
  return generation;
}

// Share the check for a minute. A search still checks the homes on its own page.
async function sharedChanges(db: Db, markets: Market[]) {
  const rows = markets.flatMap(market => market.rows);
  const generation = createHash('sha256').update(markets.map(marketGeneration).join('')).digest('hex');
  const { page } = await purchaseChecks.read(BUYER_VERSION + '-' + generation, async () => [...await changedIds(db, rows, markets)]);
  return new Set(page);
}
// Below this, which covers any one district, a search's own homes take less work than the whole city.
const sharedFrom = 1000;

export function groupBuildings(rows: Document[]) {
  const buildings = new Map<string, Document>();
  for (const row of rows) {
    const key = row.building ?? row.home;
    const building = buildings.get(key);
    if (!building) buildings.set(key, { ...row, unit_count: 1, lowest_owner_price: row.price_total });
    else {
      building.unit_count++;
      if (row.price_total != null && (building.lowest_owner_price == null || row.price_total < building.lowest_owner_price))
        building.lowest_owner_price = row.price_total;
    }
  }
  return [...buildings.values()];
}

export async function rankedPurchases(db: Db, params: URLSearchParams, preferences: RankingPreferences = {},
  { since = 0, focus = '', bounds, page }: { since?: number; focus?: string; bounds?: number[];
    page?: { offset: number; limit: number } } = {}) {
  const f = filtersFromParams(params);
  const selected = [...new Set(f.district.split(',').map(validateDistrict).filter((d): d is string => !!d))];
  const names = selected.length ? selected : districts;
  const markets = await currentMarkets(db, names, await preparedMarkets(db, names, loadMarket));
  const sources = selectedSources(f.sources);
  const minimum = validateMinScore(f.minScore);
  const grade = energyGradeParam(f.minEnergyClass);
  const plan = financingParams(params);
  const cash = f.maxEquity ? Number(f.maxEquity) : Infinity;
  const walk = walkLimit(f.maxCommute, f.destLat, f.destLon, f.includeUnknownWalk);
  // A linked home stays selected while the buyer moves the map around it. Every other filter still applies.
  const linked = bounds && focus ? markets.flatMap(market => market.rows).find(row => row._id === focus) : undefined;
  const pinned = linked && (linked.building ?? linked.home);
  const elsewhere = new Set<string>();
  const matches: Document[] = [];
  for (const market of markets) {
    const check = priceCheck(market.prices);
    for (const ad of market.rows) {
      if (f.lift && ad.lift_present !== true) continue;
      if (sources.length && !sources.includes(ad.source_enum ?? ad.source)) continue;
      if (ad.restricted_use || (!f.includeLeasehold && ad.leasehold_disclosed) ||
          (!f.includeIndefinitelyRented && ad.possession.endsWith('tenancy'))) continue;
      if (!ad.title || !listingPhoto(ad) || (since && !(ad.first_scraped_at > since))) continue;
      if (ad.price_on_request && !f.includePriceOnRequest) continue;
      if ((+f.maxPrice > 0 || f.maxEquity) && !(ad.package_eur > 0)) continue;
      if (+f.maxPrice > 0 && ad.package_eur > +f.maxPrice) continue;
      if (f.commissionFree && !ad.commission_free) continue;
      if ([['rooms', f.minRooms], ['area_m2', f.minArea], ['year_built', f.minYear]]
        .some(([field, min]) => +min > 0 && !(ad[field] >= +min))) continue;
      if (f.balcony && !(ad.balcony_terrace === true || Number(ad.balcony_terrace) > 0)) continue;
      if (f.minFloor) {
        const level = String(ad.floor_level ?? ad.floor ?? '');
        const floor = /^(?:EG|Erdgescho)/i.test(level) ? 0 : Number(level.match(/^-?\d+/)?.[0]);
        if (!(floor >= +f.minFloor)) continue;
      }
      const condition = String(ad.condition || ad.building_condition || '');
      if (f.condition === 'renovation' && !ad.needs_work) continue;
      if (f.condition === 'good' && (ad.needs_work || !/gut|gepflegt|saniert|renoviert/i.test(condition))) continue;
      if (f.condition === 'new' && (ad.needs_work || !/neubau|erstbezug|neuwertig|^neu$/i.test(condition))) continue;
      if (grade && !(energyGrade(ad) && ENERGY_GRADES.indexOf(energyGrade(ad)!) <= ENERGY_GRADES.indexOf(grade))) continue;
      if (params.get('unfinanceable') === 'false' && ad.estimated_down_pct > 30 && ad.bank_score_confidence !== 'low') continue;
      if (Number.isFinite(cash) && (plan.ltv == null ? ad.estimated_equity_eur :
        buyerFinancing(ad.package_eur, plan, ad.estimated_down_pct, ad).cash_needed_eur) > cash) continue;
      const ranking = personalRanking(ad, market, preferences);
      const score = publicScore(ranking);
      if (minimum && (score == null || score < minimum)) continue;
      const metro = routedMinutes(ranking);
      if (f.maxUbahn && metro != null && metro > +f.maxUbahn) continue;
      const price = check(ad);
      if (+f.belowAvgPct > 0 && (price.price_vs_avg_pct ?? Infinity) > -Number(f.belowAvgPct)) continue;
      if (walk || bounds) {
        const pin = listingLocation(ad);
        if (walk && !walk.matches(pin)) continue;
        const p = pin.coordinates;
        if (bounds && (!p || p.lat < bounds[0] || p.lon < bounds[1] || p.lat > bounds[2] || p.lon > bounds[3])) {
          if ((ad.building ?? ad.home) !== pinned) continue;
          elsewhere.add(ad._id);
        }
      }
      matches.push({ ...ad, ...price, ranking, score, ubahn_walk_minutes: metro });
    }
  }
  // Facts can come from a linked copy. Withhold the unit until the next complete
  // ranking if any current copy's terms changed, even on a source-filtered search.
  const shared = page && matches.length > sharedFrom && (process.env.VERCEL || process.env.PREPARED_PURCHASES);
  const changed = shared ? await sharedChanges(db, markets) : await changedIds(db, matches, markets);
  const current = matches.filter(row => !changed.has(row._id));
  let rows = distinctHomes(current);
  // Without the linked home, its neighbours outside the area have no reason to stay.
  if (elsewhere.size && !rows.some(row => row._id === focus)) rows = rows.filter(row => !elsewhere.has(row._id));
  const sort = validateSort(f.sortBy);
  const by = (row: Document) => sort === 'price_asc' ? -(row.package_eur ?? Infinity)
    : sort === 'price_desc' ? row.package_eur ?? -Infinity
    : sort === 'area_desc' ? row.area_m2 : sort === 'date_desc' ? row.first_scraped_at ?? 0 : row.score ?? -1;
  const order = (a: Document, b: Document) => by(b) - by(a) ||
    b.first_scraped_at - a.first_scraped_at || a._id.localeCompare(b._id);
  rows.sort(order);
  const groups = groupBuildings(rows);
  // A deep link highlights its matching unit within a building. Never shift
  // a result already on screen to the top or bypass the buyer's filters.
  const focusedHome = focus && rows.find(row => row._id === focus);
  if (focusedHome) {
    const index = groups.findIndex(row => (row.building ?? row.home) === (focusedHome.building ?? focusedHome.home));
    const { unit_count, lowest_owner_price } = groups[index];
    groups[index] = { ...focusedHome, unit_count, lowest_owner_price };
    if (index >= Math.min(freeListings, Number(params.get('limit')) || freeListings)) {
      groups.unshift(groups.splice(index, 1)[0]);
    }
  }
  const revision = createHash('sha256').update(JSON.stringify(groups.map(r =>
    [r._id, r.score, r.ranking?.preference, r.ranking?.graetzlId, r.ubahn_walk_minutes, r.price_total, r.first_scraped_at, r.unit_count, r.lowest_owner_price]))).digest('hex');
  if (!shared) return { rows: groups, revision, homes: rows };

  // Fill the page with homes that are still current. Offsets count the shared order, so no home is skipped or repeated.
  const units = new Map<string, Document[]>();
  for (const row of current) {
    const key = row.building ?? row.home;
    const unit = units.get(key);
    if (unit) unit.push(row);
    else units.set(key, [row]);
  }
  const shown: Document[] = [];
  let next = page.offset;
  let total = groups.length;
  while (shown.length < page.limit && next < groups.length) {
    // Many sold homes in a row must not take a query each.
    const batch = groups.slice(next, next + Math.max(20, page.limit - shown.length)).map(row => ({ row, all: units.get(row.building ?? row.home)! }));
    const gone = await changedIds(db, batch.flatMap(({ all }) => all), markets);
    for (const { row, all } of batch) {
      if (shown.length === page.limit) break;
      next++;
      // Without the linked home, its neighbours outside the area have no reason to stay.
      const left = all.filter(unit => !gone.has(unit._id) && !(gone.has(focus) && elsewhere.has(unit._id)));
      if (!left.length) total--;
      else if (left.length === all.length) shown.push(row);
      else {
        const homes = distinctHomes(left).sort(order);
        shown.push({ ...groupBuildings(homes)[0], ...homes.find(unit => unit._id === focus) });
      }
    }
  }
  return { rows: groups, revision, homes: rows, page: { rows: shown, total, next: next < groups.length ? next : null } };
}
