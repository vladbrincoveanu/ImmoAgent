import { createHash } from 'node:crypto';
import { ObjectId, type Db, type Document } from 'mongodb';
import { listingLocation } from './listing-location';
import { validateDistrict, validateMinScore, validateSort } from './validators';
import { areaPreference, purchaseScorer, total, type RankingPreferences, type Ranking } from './purchase-ranking';
import { currentPurchase, livingAreaStages, ordinarySale, termsRevision } from './purchase-quality';
import { plausiblePurchaseRate } from './purchase-listing-query';
import { packageStages } from './purchase-package';
import { districts, preparedMarkets, publishMarkets, UNKNOWN_DISTRICT, type Market } from './ranking-snapshot';
import { priceCheck, type PriceContext } from './price-check';
import { distribution, type DistrictPrices } from './market-history';
import { buyerAd, distinctHomes, earliest, earliestSeen, mergeCopies, pastSightings, rankingInput } from './purchase-homes';
import { listingPhoto } from './listing-photo';
import { RankingPending } from './ranking-pending';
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
const unitMentions = new RegExp(String.raw`(?:(?:ab dem |ab |bis zum |vom )?\b\d{1,2}\.\s*(?:liftstock|stock(?:werk)?|obergescho(?:ss|ß)|og|etage)\b` +
  String.raw`|\bEG\s*\+\s*\d{1,2}\.\s*OG\b|\b(?:liegt|befindet sich|wohnung) im erdgescho(?:ss|ß)` +
  String.raw`|\b(?:top|stiege|stg|trakt|flügel)\.?\s*(?:nr\.?\s*)?[:.-]?\s*\w+(?:\s*-?\s*zi\w*)?)`, 'i');
const mentions = (field: string) => ({ $map: { in: '$$this.match', input: { $regexFindAll: { regex: unitMentions,
  input: { $convert: { input: '$' + field, to: 'string', onNull: '', onError: '' } } } } } });
const pastProjection = { $project: { ...Object.fromEntries(('unit_number title address bezirk parent_project_id source_enum source ' +
  'price_total area_m2 rooms floor floor_level coordinates coordinate_source first_scraped_at first_seen_at processed_at ' +
  'price_history.date price_history.recorded_at').split(' ').map(field => [field, 1])),
  description: mentions('description'), purchase_description: mentions('purchase_description') } };

function marketPrices(rows: Document[]): PriceContext {
  const valid = rows.filter(r => !r.price_on_request && r.price_total > 0 && !r.price_excluded && r.bezirk);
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

async function loadMarket(db: Db, district: string, signal: AbortSignal, detailId?: string): Promise<Market> {
  const match = district === UNKNOWN_DISTRICT
    ? [{ $match: { $nor: districts.flatMap(d => districtStages(d === UNKNOWN_DISTRICT ? null : d).map(s => s.$match)) } }]
    : districtStages(district);
  const listings = db.collection('listings');
  const ads = await listings.aggregate([...match, { $match: { ...currentPurchase(), area_m2: { $gt: 0 } } },
    { $set: { terms_revision: termsRevision } }, ...livingAreaStages, ...packageStages(), listingProjection], { signal, batchSize: 500 }).toArray();
  const ids = [...new Set(ads.map(ad => ad.property_id).filter(Boolean))];
  // Withdrawn copies can establish age, never current prices or availability.
  // A reload for one home keeps the date from the prepared ranking instead of reading them again.
  const past = detailId ? [] : await listings.aggregate([...match, { $match: { $and: [ordinarySale, { $nor: [currentPurchase()] }],
    area_m2: { $gt: 0 } } }, ...livingAreaStages, pastProjection], { signal, batchSize: 500 }).toArray();
  const first = pastSightings(past.map(ad => ({ ...ad, description: ad.description?.join('\n'),
    purchase_description: ad.purchase_description?.join('\n') || undefined })));
  if (ids.length) {
    const peers = await listings.find({ ...ordinarySale, property_id: { $in: ids } }, { signal, projection: {
      property_id: 1, first_scraped_at: 1, first_seen_at: 1, processed_at: 1, 'price_history.date': 1, 'price_history.recorded_at': 1,
    } }).toArray();
    for (const peer of peers) {
      const date = earliestSeen(peer);
      if (date) first.set(peer.property_id, Math.min(date, first.get(peer.property_id) ?? Infinity));
    }
  }
  const rows = mergeCopies(ads.map(ad => {
    const row = buyerAd(ad);
    row._id = String(ad._id);
    // Never persist ad bodies, agent contact information or galleries in a snapshot.
    for (const field of ['description', 'purchase_description', 'special_features']) delete row[field];
    return row;
  }), first, detailId).filter(row => !row.is_auction && !row.investor_only &&
    (row.price_on_request ? row.price_total == null : plausiblePurchaseRate(row.price_total / row.area_m2)));
  const homes = distinctHomes(rows);
  const score = purchaseScorer(homes);
  for (const row of rows) row.ranking = score(row);
  return { rows, prices: marketPrices(homes) };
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
  let [market] = await preparedMarkets(db, [district], loadMarket);
  const id = String(ad._id);
  const byId = (row: Document) => row._id === id;
  let prepared = market.rows.find(byId);
  const linked = prepared ?? market.rows.find(row => row.linked_terms?.some(byId));
  const known = linked ?? market.rows.find(row => row.home === current.home);
  const rebuild = linked?.linked_terms && (!prepared || prepared.processed_at !== current.processed_at ||
    !unchanged(linked, await currentIds(db, [linked])));
  if (rebuild) {
    // Reassess the requested ID even if a newer duplicate now represents the unit.
    market = await loadMarket(db, district, AbortSignal.timeout(30_000), id);
    prepared = market.rows.find(byId);
  }
  // The live reload can observe a rescrape after the initial detail read.
  const usePrepared = prepared && (rebuild ? prepared.processed_at >= current.processed_at
    : prepared.processed_at === current.processed_at && prepared.terms_revision === current.terms_revision);
  const row = usePrepared ? { ...current, ...prepared } : current;
  // An ad refreshed since the last ranking is as old as the home was then.
  row.first_scraped_at = earliest(row.first_scraped_at, known?.first_scraped_at);
  return { row, market, ranking: personalRanking(row, market, preferences), check: priceCheck(market.prices)(row) };
}

/** Without a ranking, fall back to what this one ad says. Callers must say that its linked ads are unchecked. */
export async function assessmentOrAd(db: Db, ad: Document, preferences?: RankingPreferences) {
  try {
    return { pending: false as const, ...await listingAssessment(db, ad, preferences) };
  } catch (error) {
    if (!(error instanceof RankingPending)) throw error;
    const row = buyerAd(ad);
    // A linked ad can disclose a tenancy or an earlier sighting, so claim neither a vacant flat nor a date.
    if (!row.possession.endsWith('tenancy')) Object.assign(row, { possession: 'unknown', advertised_handover: null });
    Object.assign(row, { first_scraped_at: null, first_seen_at: null });
    return { pending: true as const, row, ranking: undefined, check: {} };
  }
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
  { since = 0, focus = '', bounds }: { since?: number; focus?: string; bounds?: number[] } = {}) {
  const f = filtersFromParams(params);
  const selected = [...new Set(f.district.split(',').map(validateDistrict).filter((d): d is string => !!d))];
  const names = selected.length ? selected : districts;
  // An alert mails homes first seen after a date. Never decide that from an older version's ranking.
  const markets = await preparedMarkets(db, names, loadMarket, since > 0);
  const sources = selectedSources(f.sources);
  const minimum = validateMinScore(f.minScore);
  const grade = energyGradeParam(f.minEnergyClass);
  const plan = financingParams(params);
  const cash = f.maxEquity ? Number(f.maxEquity) : Infinity;
  const walk = walkLimit(f.maxCommute, f.destLat, f.destLon, f.includeUnknownWalk);
  const matches: Document[] = [];
  for (const market of markets) {
    const check = priceCheck(market.prices);
    for (const ad of market.rows) {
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
      if (f.lift && ad.lift_present !== true) continue;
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
        if (bounds && (!p || p.lat < bounds[0] || p.lon < bounds[1] || p.lat > bounds[2] || p.lon > bounds[3])) continue;
      }
      matches.push({ ...ad, ...price, ranking, score, ubahn_walk_minutes: metro });
    }
  }
  // Facts can come from a linked copy. Withhold the unit until the next complete
  // ranking if any current copy's terms changed, even on a source-filtered search.
  const live = await currentIds(db, matches);
  const rows = distinctHomes(matches.filter(row => unchanged(row, live)));
  const sort = validateSort(f.sortBy);
  const by = (row: Document) => sort === 'price_asc' ? -(row.package_eur ?? Infinity)
    : sort === 'price_desc' ? row.package_eur ?? -Infinity
    : sort === 'area_desc' ? row.area_m2 : sort === 'date_desc' ? row.first_scraped_at ?? 0 : row.score ?? -1;
  rows.sort((a, b) => by(b) - by(a) ||
    b.first_scraped_at - a.first_scraped_at || a._id.localeCompare(b._id));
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
  return { rows: groups, revision, homes: rows };
}
