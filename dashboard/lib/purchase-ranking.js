// One calculator for purchase search and the scheduled Python report. Inputs
// are verified server-side. Nothing here reads or writes a buyer's settings.
const { indefinitelyRented, leasedLand } = require('./tenure-patterns');
const { ownerTerms } = require('./owner-terms');
const { atEntrance } = require('./purchase-walks');

const neutral = { energy: 5, condition: 2.5, preferences: 5 };
const fixed = Object.values(neutral).reduce((a, b) => a + b);
const curves = {
  metro: [12, [3, 5, 7, 10, 12, 15, 20], [1, .95, .8, .55, .35, .15, 0]],
  school: [3, [7, 12, 20]],
  kindergarten: [2, [5, 10, 15]],
  supermarket: [4, [4, 8, 15]],
  transit: [3, [3, 6, 12]],
  park: [.75, [5, 10, 20]],
  playground: [.75, [5, 10, 15]],
  pharmacy: [.5, [8, 12, 20]],
};

function interpolate(x, anchors, values = [1, .5, 0]) {
  if (x <= anchors[0]) return values[0];
  const i = anchors.findIndex(a => a >= x);
  if (i < 0) return values.at(-1);
  const t = (x - anchors[i - 1]) / (anchors[i] - anchors[i - 1]);
  return values[i - 1] + t * (values[i] - values[i - 1]);
}

function walks(routes) {
  const result = [];
  for (const [kind, [limit, times, shares]] of Object.entries(curves)) {
    const options = routes?.[kind] ?? [];
    const weights = ['school', 'kindergarten', 'supermarket'].includes(kind) ? [.8, .2] : [1];
    weights.forEach((weight, i) => {
      const route = options[i];
      const max = weight * limit;
      const points = route ? max * interpolate(route.minutes, times, shares) : null;
      result.push({ kind, second: i > 0, ...route, max, points });
    });
  }
  return result;
}

const penalties = {
  traffic: [5, 10], air: [4, 8], flood: [5, 10], rain: [5, 10], industry: [3, 6], nightlife: [2.5, 5],
};

function environment(ad, place) {
  // Dated observations are attached to a specific entrance. A private
  // correction must never carry an old building's warnings to a new one.
  const evidence = (Array.isArray(ad.environmental_evidence) ? ad.environmental_evidence : [])
    .filter(e => e?.entrance && e.entrance === ad.entrance && e.source && e.date && Object.hasOwn(penalties, e.kind));
  const bedroom = evidence.some(e => e.kind === 'traffic' && e.bedroom && e.confirmed);
  const losses = new Map();
  const warnings = [];
  let quiet = null;
  let air = null;
  for (const e of evidence) {
    const { kind, level } = e;
    if (kind === 'traffic' && bedroom && !e.bedroom) continue;
    const valid = e.confirmed && !e.forecast && !e.extremeOnly &&
      (!['air', 'nightlife', 'industry'].includes(kind) || e.recurring);
    if (!valid || !['clear', 'moderate', 'high', 'severe'].includes(level)) {
      warnings.push({ kind, loss: 0, source: e.source, date: e.date });
      continue;
    }
    const severe = level === 'severe' && (kind !== 'air' || e.corroborated);
    const serious = level === 'high' || level === 'severe';
    if (kind === 'traffic') quiet = Math.min(quiet ?? 1.5, serious ? 0 : level === 'moderate' ? .75 : 1.5);
    if (kind === 'air') air = Math.min(air ?? 1.5, serious ? 0 : level === 'moderate' ? .75 : 1.5);
    if (level === 'clear') continue;
    const effect = kind === 'traffic' || kind === 'nightlife' || e.sleepDisruption ? 'sleep'
      : kind === 'rain' ? 'flood' : kind;
    const loss = serious ? penalties[kind][Number(severe)] : 0;
    losses.set(effect, Math.max(loss, losses.get(effect) ?? 0));
    warnings.push({ kind, severe, loss, source: e.source, date: e.date });
  }
  const green = place.green ?? null;
  const lost = Math.min(20, [...losses.values()].reduce((a, b) => a + b, 0));
  // The loss already includes the corresponding lost baseline credit.
  const included = (losses.get('sleep') && quiet != null ? 1.5 - quiet : 0)
    + (losses.get('air') && air != null ? 1.5 - air : 0);
  const pending = (quiet == null ? 1.5 : 0) + (air == null ? 1.5 : 0) + (green == null ? 1 : 0);
  return { quiet, air, green, pending, warnings, lost, extra: lost - included,
    evidence: evidence.map(({ kind, source, date, modelled }) => ({ kind, source, date, modelled })),
    points: (quiet ?? 0) + (air ?? 0) + (green ?? 0) };
}

function band(x, limits) {
  return Number.isFinite(x) ? limits.findIndex(limit => x <= limit) : null;
}

// Match groupedPurchases for legacy publisher copies without a property ID.
// A private correction must never change the published grouping key.
function homeKey(ad) {
  if (ad.home) return ad.home;
  if (ad.property_id != null) return String(ad.property_id);
  const [title, address, unit] = [ad.title, ad.address, ad.unit_number].map(v => String(v ?? '').trim().toLowerCase());
  if (!title || !ad.bezirk || !ad.rooms || !ad.area_m2) return String(ad.url ?? ad._id);
  return JSON.stringify([title, address, unit, ad.bezirk, ad.rooms, ad.floor, ad.area_m2, unit && address ? null : ad.price_total]);
}

function describe(ad) {
  const place = atEntrance(ad.entrance);
  const zip = String(ad.bezirk ?? '');
  const district = /^0?([1-9]|1\d|2[0-3])$/.test(zip) ? String(1000 + Number(zip) * 10) : zip;
  const development = ad.parent_project_id ? (ad.source_enum ?? ad.source) + '/' + ad.parent_project_id : ad.entrance;
  const text = [ad.title, ad.description, ad.purchase_description, ad.special_features].flat().filter(Boolean);
  const terms = ad.investor_only == null ? ownerTerms(ad) : ad;
  const traits = {
    renovation: !!terms.needs_work,
    leasedLand: ad.leasehold === true || ad.ownership === 'leasehold' || text.some(t => leasedLand.test(t)),
    indefinite: ad.availability_status === 'rented_unbefristet' || indefinitelyRented.test(ad.available_from) ||
      text.some(t => indefinitelyRented.test(t)),
    type: ad.property_type ?? 'flat',
    rooms: ad.rooms, period: band(ad.year_built, [1945, 1980, 2000, 2015]),
    condition: (typeof ad.condition === 'string' && ad.condition.trim().toLowerCase()) || ad.building_condition,
    work: ad.work_required, outside: ad.balcony_terrace ?? (ad.free_area_m2 > 0 ? true : null), garden: ad.garden,
    floor: band(ad.floor ?? ad.floor_level, [0, 4]), lift: ad.lift_present,
    metro: band(place.routes?.metro?.[0]?.minutes, [7, 15]),
    tenure: ad.ownership ?? ad.leasehold, tenancy: ad.availability_status,
  };
  const excluded = ad.price_excluded || terms.investor_only || terms.is_auction || terms.restricted_use ||
    traits.leasedLand || traits.indefinite || /^rented/.test(ad.availability_status) ||
    text.some(t => /(?<!nicht )\bvermietet(?:e[mnrs]?)?\b(?! werden)/i.test(t));
  return { ad, district, place, development, traits, excluded,
    home: homeKey(ad), area: ad.area_m2, price: terms.owner_price ?? ad.price_total };
}

function comparable(home, other) {
  if (home.home === other.home || other.area * 100 < home.area * 85 || other.area * 100 > home.area * 115) return false;
  for (const key in home.traits) {
    const a = home.traits[key], b = other.traits[key];
    // Documented work can bring this home up to the comparison standard.
    if ((key === 'work' || key === 'condition') && home.ad.required_work_eur > 0 && b != null &&
        other.traits.work === false) continue;
    if (a != null && b != null && a !== b) return false;
  }
  return true;
}

function quantile(sample, q) {
  let total = 0;
  for (let i = 0; i < sample.length; i++) {
    total += sample[i].weight;
    if (Math.abs(total - q) < 1e-10 && i + 1 < sample.length) return (sample[i].rate + sample[i + 1].rate) / 2;
    if (total >= q) return sample[i].rate;
  }
  return sample.at(-1).rate;
}

function comparison(home, candidates) {
  const { ad, price, area, place, traits } = home;
  const unknown = Object.keys(traits).filter(k => traits[k] == null);
  const none = { points: null, unknown, count: 0 };
  if (home.excluded || !(area > 0 && price > 0 && ad.rooms > 0) || ad.price_on_request) return none;
  // Compare on equal terms before counting homes or testing project independence.
  const similar = candidates.filter(other => comparable(home, other));
  const needsWork = ad.required_work_eur > 0 && ad.work_required !== false;
  const parking = ad.compulsory_parking_eur > 0 && !ad.parking_included;
  const matches = similar.filter(x => (!needsWork || x.traits.work === false || x.ad.required_work_eur > 0) &&
    (!parking || x.ad.parking_included === true || x.ad.compulsory_parking_eur > 0));
  const local = place.id ? matches.filter(other => other.place.id === place.id && other.development) : [];
  const projects = new Map();
  for (const item of local) projects.set(item.development, (projects.get(item.development) ?? 0) + 1);
  const strong = local.length >= 8 && projects.size >= 4;
  if (!strong && matches.length < 15) return { ...none, count: matches.length };
  const rows = strong ? local : matches;
  // Only equal documented work on the selected homes cancels out.
  const work = needsWork && !rows.every(x => x.traits.work !== false && x.ad.required_work_eur === ad.required_work_eur);
  function extras(row) {
    return (work && row.work_required !== false && Number.isFinite(row.required_work_eur) && row.required_work_eur > 0 ? row.required_work_eur : 0)
      + ((parking || ad.parking_included) && !row.parking_included && Number.isFinite(row.compulsory_parking_eur) && row.compulsory_parking_eur > 0 ? row.compulsory_parking_eur : 0);
  }
  // Equal total weight per independent project caps its share at 25%.
  const sample = rows.map(x => ({
    rate: (x.price + extras(x.ad)) / x.area,
    weight: strong ? 1 / (projects.size * projects.get(x.development)) : 1 / rows.length,
  })).sort((a, b) => a.rate - b.rate);
  const median = quantile(sample, .5), lower = quantile(sample, .25);
  const adjustment = extras(ad);
  const rate = (price + adjustment) / area;
  const delta = 100 * (rate - median) / median;
  const unresolved = !!ad.unresolved_costs || !!ad.sonderumlage_risk ||
    (ad.work_required && !ad.required_work_eur);
  return { points: interpolate(delta, [-20, -10, 0, 10, 20], [30, 24, 15, 6, 0]),
    scope: strong ? 'Grätzl' : 'District', count: rows.length, projects: strong ? projects.size : null,
    adjustment, rate, median, lower, delta, unknown, unresolved: !!unresolved,
    exceptional: strong && delta <= -15 && rate < lower && !unresolved };
}

const level = x => [0, 4, 8, 12, 15].includes(x) ? x : undefined;

// The only part of a home's score that differs between buyers.
function areaPreference(preferences, district, graetzl) {
  const exception = graetzl ? level(preferences.graetzl?.[graetzl]) : undefined;
  const known = /^1(0[1-9]|1\d|2[0-3])0$/.test(district);
  return { exception, preference: exception ?? (known ? level(preferences.districts?.[district]) ?? 8 : null) };
}

const total = points => Math.max(0, Math.min(100, Number(points.toFixed(8))));

// Market rows are already current, deduplicated and independent of buyer filters.
// Partition once so citywide ranking only compares like-sized, same-room homes.
function purchaseScorer(market, preferences = {}) {
  const buckets = new Map();
  const bucket = h => h.district + '/' + h.ad.rooms;
  for (const ad of market) {
    if (!(ad.area_m2 > 0 && ad.price_total > 0 && ad.rooms > 0) || ad.price_on_request) continue;
    const home = describe(ad);
    if (home.excluded) continue;
    const key = bucket(home);
    if (!buckets.has(key)) buckets.set(key, []);
    buckets.get(key).push(home);
  }
  return ad => {
    const home = describe(ad);
    const { district, place } = home;
    const { exception, preference } = areaPreference(preferences, district, place.id);
    const access = walks(place.routes);
    const surroundings = environment(ad, place);
    const value = comparison(home, buckets.get(bucket(home)) ?? []);
    const pendingWalks = access.reduce((n, route) => n + (route.points == null ? route.max : 0), 0);
    const pending = Number((pendingWalks + surroundings.pending + (preference == null ? 15 : 0)
      + (value.points == null ? 30 : 0)).toFixed(4));
    const walking = access.reduce((n, route) => n + (route.points ?? 0), 0);
    const location = (preference ?? 0) + walking + surroundings.points;
    const earned = location + (value.points ?? 0) - surroundings.extra;
    const score = total(earned + fixed);
    const confidence = pending >= 26 ? 'low' : pending || value.scope === 'District' || value.unknown.length ||
      access.some(route => route.stepFree === null) ? 'medium' : 'high';
    return { version: 'vienna-1', score, earned, assessed: 75 - pending, pending, neutral, fixed, confidence,
      preference, preferenceSource: exception != null ? 'Grätzl' : 'District', district,
      graetzl: place.name ?? null, graetzlId: place.id || null, verified: !!ad.entrance,
      location, walking, access, walkDate: place.date, surroundings, value,
      verification: !ad.entrance ? 'Address needs verification' : pendingWalks ? 'Walking route pending' : null };
  };
}

module.exports = { purchaseScorer, areaPreference, total };
