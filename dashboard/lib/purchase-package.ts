import type { Document } from 'mongodb';
import { financingParams, priceForCash } from './financing';

// Match the local price clause, not other figures (monthly parking rent,
// operating costs, VAT, etc.) further down the ad. Never guess a surcharge.
const parking = String.raw`(?:tief)?garagen?(?:stellplatz|platz|box)?|(?:pkw[- ]?)?stellplatz|abstellplatz|parkplatz`;
const spaces = String.raw`(?:(?:tief)?garagen|abstell|stell|park|(?:tief)?garagenstell)plätze`;
const packageSignal = new RegExp(parking + '|' + spaces + '|gesamtkaufpreis', 'i');
const amount = String.raw`(?:€|eur(?:o)?)?\s*(\d{1,3}(?:[. ]\d{3}){1,2}|\d{4,8})(?!\d|[.]\d|,\d*[1-9])`;
const total = new RegExp(String.raw`\bgesamtkaufpreis\s*(?:beträgt|von|:|=)?\s*${amount}`, 'i');
const plus = String.raw`(?:zzgl\.?|zuzüglich)`;
// Not after "Auf Wunsch: zzgl. EUR 30.000 Garagenstellplatz".
const taken = '(?<!auf wunsch |auf wunsch: |(?<!nicht )optional |(?<!nicht )optional: )';
// "Garage Nr 25 (VERPFLICHTEND) EUR 25.900" and "Der Kauf eines Stellplatzes ist verpflichtend. Der Kaufpreis von EUR 25.900"
const linked = String.raw`(?:es)?(?:\s*\(?nr\.?\s*\d+\)?)?(?:\s*\((?:optional zu erwerben|verpflichtend)\)|\s+ist\s+verpflichtend(?:\s+anzukaufen)?\.\s+(?:der\s+)?kaufpreis(?:\s+von)?|(?:\s+welcher)?(?:\s+muss)?(?=\s+für\s))?`;
const space = new RegExp(String.raw`\b(?:${parking})${linked}[\s:(,–-]*(?:(?:um|für|kostet|zum (?:kauf)?preis von|verpflichtend zu kaufen)\s+)?(?:${plus}\s*)?${amount}`, 'i');
// A space that belongs to the home at its own price: "Zur Wohnung gehört auch ein Garagenstellplatz, der EUR 11.000 kostet".
const belongs = new RegExp(String.raw`(?:${[
  String.raw`\bzur wohnung gehört (?:auch )?(?:ein|eine) (?:${parking}), (?:der|die|das) `,
  String.raw`\bwohnung wird mit (?:einem|einer) (?:${parking}) verkauft \((?:kaufpreis:? )?`,
  String.raw`(?:\bgemeinsam mit der wohnung (?:veräußert|verkauft|zu erwerben ist)|platz muss miterworben werden)\. der (?:kauf)?preis für (?:den|die|das) (?:${parking}) (?:beträgt|beläuft sich auf) `,
  String.raw`${taken}\bzzgl\. (?=(?:€|eur) ?[\d.]{4,9}(?:,[-–\d]{1,3})? (?:${parking})\b)`,
  String.raw`\b(?:kauf)?preis für (?:den|die|das) (?:da)?zugehörigen? (?:[a-zäöü]+-)?(?:stapel|duplex)?(?:${parking}) beträgt `,
  String.raw`\b(?:${parking})(?: \([^)€]{1,40}\))?:? (?=(?:€|eur) ?[\d.]{4,9}(?:,[-–\d]{1,3})? (?:zuzüglich|zzgl\.) zum (?:kauf|angebots)preis\b)`,
].join('|')})${amount}`, 'i');
// A trailing "zzgl. USt." describes tax on the space, not an obligation to buy it.
const extra = String.raw`(?<!nicht\s|kein\s|keine\s)(?:verpflichtend\w*|obligatorisch\w*|mitzukaufen|mitzuerwerben|muss (?:für [^.!?;]{0,12}(?:\.\d{3})?[^.!?;]{0,8})?(?:mit|dazu ?)?(?:gekauft|erworben) werden|(?:gekauft|erworben) werden muss)`;
// "Tiefgaragenstellplatz: EUR 29.000,00 (zzgl. 20% USt) für Anleger, EUR 31.000,00 für Eigennutzer"
const ownerSpace = new RegExp(String.raw`\b(?:${parking}):? ?(?:€|eur) ?[\d.]{4,9}(?:,\d{2})? \(zzgl\. 20 ?% ust\.?\) für anleger, ${amount}(?:,\d{2})? für eigennutzer`, 'i');
// In "Anlegerpreis zzgl. 20 % USt, Stellplatz: EUR 50.000" only the tax comes on top.
const plusSpace = taken + plus + String.raw`(?!\s*\(?\d+\s*%|\s*(?:gesetzl\S*\s*)?(?:ust|mwst|umsatzsteuer))`;
// Two compulsory spaces "je EUR 50.000" have no single price that we could add.
const tiedSpaces = String.raw`\b${spaces}\b(?:[^.!?;]|\.(?=\d)){0,40}\bverpflichtend|\bverpflichtend die \d+ ${spaces}\b`;
const tied = String.raw`\b(?:nur|ausschließlich) (?:gemeinsam|zusammen) mit (?:dem|der|einem|einer) (?:${parking})\b`;
const compulsory = new RegExp(String.raw`${tied}|\bzu jeder wohnung ein (?:${parking}) zu erwerben|${tiedSpaces}|(?:${plusSpace}|${extra})(?:[^.!?;]|\.(?=\d)){0,35}\b(?:${parking})(?:es)?\b|\b(?:${parking})\b[\s:(,–-]*${plus}\s*${amount}|\b(?:${parking})(?:es)?(?![a-zäöüß])(?:\s*\(nr\.?\s*\d+\))?(?:[^.!?;]|\.(?=\d)){0,60}?${extra}`, 'i');
// A buyer may take the space: "kann um € 44.000 erworben werden", "besteht die Möglichkeit", "steht zur Verfügung", "je Stellplatz".
const inSentence = String.raw`(?:[^.!?;]|\.(?=\d))`;
const optional = new RegExp([
  String.raw`(?<!nicht\s)optional[^.!?;]{0,60}\b(?:${parking})\b|\b(?:${parking})\b${inSentence}{0,45}?(?<!nicht\s)optional`,
  String.raw`(?:\bkann(?! (?:nur|ausschließlich)\b)${inSentence}{0,60}?\b(?:${parking})|\b(?:${parking})\s+kann)\b${inSentence}{0,90}?\b(?:an)?(?:gekauft|erworben) werden`,
  String.raw`\bmöglichkeit\b${inSentence}{0,40}?\b(?:${parking})\b${inSentence}{0,40}?\b(?:erwerben|kaufen)`,
  String.raw`\bsteht ein(?:\s+\w+)?\s+(?:${parking})\b${inSentence}{0,60}?\bzur verfügung`,
  String.raw`\b(?:${parking})\b${inSentence}{0,30}? steht (?:zusätzlich )?zum (?:erwerb|kauf) zur verfügung`,
  String.raw`\b(?:kauf)?preis (?:je|pro) (?:${parking})\b|\bauf wunsch (?:${parking})\b|\b(?:auf wunsch|(?<!nicht )optional):? zzgl\. ${amount}(?:,[-–\d]{1,3})? (?:${parking})\b`,
  String.raw`\b(?:${parking})\s+um\s+${amount}\s*(?:€|eur(?:o)?)?\s*erhältlich\b|\bum\s+${amount}\s*(?:€|eur(?:o)?)? (?:pro|je) (?:${parking})\b`,
].join('|'), 'i');
const included = new RegExp(String.raw`(?:inklusive|inkl\.)\s+(?:einem?\s+)?(?:${parking})\b|\b(?:${parking})\b[^.!?;]{0,40}(?<!nicht\s)(?:inkludiert|im kaufpreis enthalten)`, 'i');

// "Stellplatz Nr. 1 … Stellplatz Nr. 2 …" are two spaces, even at one price. "€ 25.900 netto" is not what a buyer pays.
const several = new RegExp(String.raw`\b(?:${parking})\s*\(?nr\.?\s*(\d+)\b[\s\S]{0,400}?\b(?:${parking})\s*\(?nr\.?\s*(?!\1\b)\d|\b(?:zwei|beide|zweite[rnms]?) (?:${parking})`, 'i');
const netPrice = new RegExp(String.raw`(?:${space.source}|${belongs.source})(?:,\d{2})?[\s,–-]*(?:(?:€|eur(?:o)?)\s*)?(?:netto|(?:zzgl\.?|zuzüglich|plus|\+)\s*(?:20\s*%\s*)?(?:ust|mwst))`, 'i');

function prices(regex: RegExp) {
  return { $map: {
    input: { $regexFindAll: { input: '$_terms', regex } }, as: 'hit',
    in: { $toDouble: { $replaceAll: { input: { $replaceAll: {
      input: { $first: '$$hit.captures' }, find: '.', replacement: '',
    } }, find: ' ', replacement: '' } } },
  } };
}

export type Package = {
  package_eur: number | null;
  parking_eur: number | null;
  parking_treatment: 'required_extra' | 'included' | 'optional' | 'unclear' | null;
  stated_package_eur: number | null;
};

// Keep the original asking price for price history and per-m² comparisons.
// Derive the budget price after deduplication and before sort, count and limit.
export function packageStages(): Document[] {
  const matches = (regex: RegExp) => ({ $regexMatch: { input: '$_terms', regex } });
  const stated = '$stated_package_eur';
  const additional = { $cond: [{ $isNumber: '$price_total' }, { $add: ['$price_total', '$parking_eur'] }, null] };
  const agrees = { $eq: [stated, additional] };
  const ambiguous = { $or: [
    { $gt: [{ $size: '$_totals' }, 1] },
    // Different prices for a space that a buyer may skip do not change the price of the home.
    // Ads repeat the clause for a compulsory space, so count equal prices once.
    { $and: [{ $not: ['$_optional'] }, { $gt: [{ $size: { $cond: [{ $and: ['$_required', { $not: [matches(several)] }] }, { $setUnion: ['$_spaces', []] }, '$_spaces'] } }, 1] }] },
    { $and: ['$_included', '$_optional'] },
    { $and: ['$_required', { $or: [matches(netPrice), matches(/\bpaketpreis\b|\bdavon entf(?:allen|ällt)\b/i)] }] },
    { $and: [{ $not: [stated] }, matches(/\bgesamtkaufpreis\s*[:=]/i)] },
    { $and: ['$_required', { $or: ['$_optional', '$_included', { $not: ['$parking_eur'] }] }] },
    { $and: [stated, { $ne: [stated, '$price_total'] }, { $or: [
      '$_optional', '$_included', { $not: [agrees] },
    ] }] },
    { $and: ['$_required', stated, { $not: [agrees] }] },
    { $and: ['$parking_eur', { $not: [{ $or: ['$_optional', '$_included', '$_required', agrees] }] }] },
  ] };
  return [
    // MongoDB does not count a nonbreaking space as white space.
    { $set: { _terms: { $replaceAll: { find: '\u00a0', replacement: ' ', input: { $concat: [
      { $convert: { input: '$title', to: 'string', onNull: '', onError: '' } }, '; ',
      { $convert: { input: { $ifNull: ['$purchase_description', '$description'] }, to: 'string', onNull: '', onError: '' } },
    ] } } } } },
    { $set: { _terms: { $cond: [matches(packageSignal), '$_terms', ''] } } },
    { $set: { _totals: prices(total), _spaces: { $concatArrays: [prices(space), prices(belongs)] },
      _required: { $or: [matches(compulsory), matches(belongs)] },
      _optional: matches(optional), _included: matches(included) } },
    // A second space at another price keeps the terms unclear.
    { $set: { _spaces: { $cond: [{ $and: [{ $eq: [{ $size: { $setUnion: ['$_spaces', []] } }, 1] }, matches(ownerSpace), { $not: [matches(several)] }] }, prices(ownerSpace), '$_spaces'] } } },
    { $set: { parking_eur: { $ifNull: [{ $first: '$_spaces' }, null] },
      stated_package_eur: { $ifNull: [{ $first: '$_totals' }, null] } } },
    { $set: { owner_parking_candidate: { $and: [
      { $eq: [{ $size: '$_totals' }, 1] }, { $eq: [{ $size: '$_spaces' }, 1] },
      { $not: ['$_optional'] }, { $not: ['$_included'] }, { $gt: ['$parking_eur', 0] },
    ] }, parking_treatment: { $switch: { branches: [
      { case: ambiguous, then: 'unclear' },
      { case: '$_optional', then: 'optional' }, { case: '$_included', then: 'included' },
      { case: { $or: ['$_required', { $and: [stated, agrees] }] }, then: 'required_extra' },
    ], default: null } } } },
    { $set: { package_eur: { $switch: { branches: [
      { case: { $or: [{ $not: [{ $isNumber: '$price_total' }] }, { $eq: ['$parking_treatment', 'unclear'] }] }, then: null },
      { case: { $eq: ['$parking_treatment', 'required_extra'] }, then: additional },
    ], default: { $ifNull: [stated, '$price_total'] } } } } },
    // The stored equity estimate was calculated from the headline alone.
    { $set: { estimated_equity_eur: { $cond: [
      { $or: ['$is_genossenschaft', { $eq: ['$coop_kind', 'private_transfer'] }, { $eq: ['$package_eur', '$price_total'] }] },
      '$estimated_equity_eur', { $cond: [
        { $and: [{ $isNumber: '$estimated_down_pct' }, { $isNumber: '$package_eur' }] },
        { $round: [{ $divide: [{ $multiply: ['$package_eur', '$estimated_down_pct'] }, 100] }] }, null,
      ] },
    ] } } },
    { $unset: ['_terms', '_totals', '_spaces', '_required', '_optional', '_included'] },
  ];
}

export function packageFacts(row: Document): Package {
  return { package_eur: row.package_eur, parking_eur: row.parking_eur,
    parking_treatment: row.parking_treatment, stated_package_eur: row.stated_package_eur };
}

export function purchaseBudget(params: URLSearchParams) {
  const { ltv, fees } = financingParams(params);
  const cash = params.get('max_equity');
  const cap = ltv != null && cash && Number.isFinite(Number(cash)) && Number(cash) >= 0
    ? priceForCash(Number(cash), ltv, fees) : undefined;
  const price = Number(params.get('max_price'));
  const max = Math.min(price > 0 ? price : Infinity, cap ?? Infinity);
  // Without a loan percentage, compare the listing's own estimate. Keep homes that have none.
  const equity = ltv == null && cash && Number.isFinite(Number(cash))
    ? { estimated_equity_eur: { $not: { $gt: Number(cash) } } } : {};
  if (Number.isFinite(max)) return [{ $match: { package_eur: { $gt: 0, $lte: max }, ...equity } }];
  return cash ? [{ $match: { package_eur: { $gt: 0 }, ...equity } }] : [];
}
