// Shared by the dashboard and the offline scorer. Read who can live in a home,
// from when and on whose land. Only explicit statements count.
const { lower, ownerTerms, restrictedUse, wordLists: ownerWords } = require('./owner-terms');

// Exclude explicit disclosures only. Keep the negations fixed-width for
// MongoDB's regex engine, and scope them to the term they precede.
function disclosure(phrases) {
  const affirmative = String.raw`\b(?<!kein\s|keine\s|keine[mnrs]\s|ohne\s|nicht\s|nicht auf\s|nicht im\s|nicht mehr\s|weder\s|pacht- oder\s|kein baurecht oder\s|no\s|not\s)`;
  return new RegExp(affirmative + '(?:' + phrases.join('|') + String.raw`)\b(?!\s*:\s*(?:nein|no)\b|\s+(?:ist\s+)?möglich\b)`, 'i');
}

const lease = String.raw`(?:(?:haupt)?mietvertr(?:ag(?:e?s)?|ägen?)|(?:haupt)?mietverh(?:ä|ae)ltnis(?:se[ns]?)?|bestandsverh(?:ä|ae)ltnis(?:se[ns]?)?)`;
const verb = String.raw`(?:(?:ist|sind|wurden?|läuft|laufen|besteht)\s+)?`;

// "Vermietet" alone can mean a fixed-term let. "Vermietbar" is an option.
const indefinitelyRented = disclosure([
  // "vermiete" is a common typo. The gap may hold the rent category: "zum Kat.A Mietzins".
  String.raw`unbefristet[\s-]+(?:(?:an|zum)\s+(?:[^.!?;]|(?<=kat)\.){1,60}\s+|und\s+gut\s+|bestandsfest\s+)?vermiet(?:et(?:e[mnrs]?)?|e)(?!\s+werden)`,
  String.raw`unbefristete[mnrs]?\s+(?:${lease}|mietern?|miete|vermietung)`,
  // A sale ad calling the home itself open-ended means its tenancy: "unbefristete 2 Zimmer Wohnung".
  String.raw`unbefristete[mnrs]?\s+(?:\d[\d,.]*[\s-]*zimmer[\s-]*)?(?:altbau)?(?:wohnung(?:en)?|altbau)`,
  // Willhaben's attribute table states the tenancy term with this one word.
  String.raw`^unbefristet$`,
  String.raw`(?:vermietet|vermietung|mietdauer|${lease})[\s:(,–-]+${verb}(?:unbefristet|auf unbestimmte zeit)`,
  String.raw`auf unbestimmte zeit vermietet`,
  String.raw`(?:rented|let) indefinitely|indefinitely (?:rented|let)|(?:open-ended|indefinite) tenancy`,
]);

// List actual Baurecht compounds to avoid "baurechtliche Bewilligung".
const leasedLand = disclosure([
  String.raw`(?<!noch\s)(?:erb)?baurechte?(?:s(?:-?wohnung(?:en|seigentum)?|-?eigentum(?:swohnung(?:en)?)?|gründen?|grund(?:stücke?[ns]?)?|liegenschaft(?:en)?|objekte?|vertr(?:ag|äge)|zins(?:e[ns]?)?|geber(?:in)?|nehmer(?:in)?|modell|basis))?`,
  String.raw`(?<!noch\s)(?:erb)?pacht(?:grund(?:stück)?|land|basis|vertrag|zins)|erbpacht(?:recht)?|grund(?:stücks)?pacht|fremdgrund`,
  String.raw`super(?:ä|ae)difikate?|(?:gepachtete[mnrs]?|fremde[mnrs]?)\s+grund(?:stück)?`,
  String.raw`grund(?:stück)?\s+(?:ist|wird)\s+(?:gepachtet|nicht mitverkauft|nicht im eigentum)`,
  String.raw`kein eigengrund|ohne grundanteil|leasehold|(?:leased|rented) land|ground lease`,
]);

// Rent the home already earns. An estimate for a future let is no evidence.
const guessed = ['möglich', 'erzielbar', 'erwartet', 'erwartend', 'geschätzt', 'angenommen', 'durchschnittlich', 'potenziell', 'potentiell',
  'prognostiziert', 'kalkuliert', 'ortsüblich', 'marktüblich'].flatMap(word => [word + 'e\\s', word + 'er\\s']).join('|');
const rentWord = String.raw`(?:(?:haupt|netto|brutto|kalt|gesamt)*miet(?:zins|einnahmen?|erlöse?|ertrag)|(?:haupt|netto|brutto|kalt|gesamt)+miete|miete netto)\b(?:[^.,;!?\n€\d]|p\.\s?a\.){0,40}`;
const sum = String.raw`(?:\s*(?:€|eur)\s*\d[\d.,]*|:\s*\d[\d.,]*|\s\d[\d.,–-]*(?=\s*(?:€|eur)))`;

const existingTenant = disclosure([
  String.raw`(?<!nicht unbefristet\s|nicht befristet\s)vermietet(?:e[mnrs]?)?(?!\s+(?:werden|wird|werden kann|oder verkauft))|sitzende[mnrs]?\s+mietern?`,
  String.raw`(?:aufrechte|bestehende|laufende|aktuelle)[mnrs]?\s+${lease}|${lease}\s+(?:wird|ist|sind|werden)\s+(?:zu\s+)?übern(?:ommen|ehmen)`,
  String.raw`mieter\s+(?:ist\s+)?vorhanden|(?:derzeitige|aktuelle|jetzige)[nr]?\s+mieter(?:in)?|bewohnt\s+von\s+(?:einem\s+|einer\s+)?mieter(?:in|n)?`,
  String.raw`${lease}\s+(?:endet|läuft)|nach\s+(?:ablauf|ende)\s+des\s+(?:befristeten\s+)?${lease}`,
  String.raw`(?<!${guessed})(?:${rentWord}|miete(?:\s*:|\s+(?:beträgt|von|derzeit|aktuell|monatlich|netto|ca\.)){0,4})${sum}`,
  String.raw`currently (?:rented|let)|tenanted|sitting tenants?|sold with (?:a )?tenants?|(?:rented|let) until`,
]);
const fixedTerm = disclosure([
  String.raw`befristet\s+(?:auf\s+[\wäöü]{1,10}\s+jahre\s+)?vermietet(?:e[mnrs]?)?(?!\s+werden)|befristete[mnrs]?\s+${lease}`,
  String.raw`(?:vermietet|${lease})[\s:(,–-]+${verb}befristet|fixed[- ]term (?:tenancy|lease)|^befristet$`,
]);
const vacant = disclosure([
  String.raw`(?:bestands?freie?[mnrs]?|bezugsfrei|mieterfrei)(?!\s+nach\b)|leer\s?stehend(?:e[mnrs]?)?(?!\s+(?:roh)?(?:dach|geschäft|lokal|büro|keller))|steht\s+(?:derzeit\s+)?leer|geräumte?\s+(?:übergabe|übergeben)`,
  String.raw`frei von (?:mietern|bestandsrechten)|vacant possession|(?:currently|is) vacant`,
]);
const immediate = disclosure([
  String.raw`sofort\s+(?:bezugsfertig|beziehbar|verfügbar|bezugsbereit)|available (?:now|immediately)`,
]);

// Only return known date tokens through the public MCP, never arbitrary words from the ad.
const month = String.raw`(?:jan(?:uar|uary)?|jän(?:ner)?|feb(?:ruar|ruary)?|märz?|mar(?:ch)?|apr(?:il)?|mai|may|june?|juni|july?|juli|aug(?:ust)?|sept?(?:ember)?|okt(?:ober)?|oct(?:ober)?|nov(?:ember)?|dez(?:ember)?|dec(?:ember)?)`;
const quarter = String.raw`(?:(?:Anfang|Mitte|Ende)\s+)?(?:(?:Q\s?[1-4]\s*[/–-]\s*)?Q\s?[1-4]|(?:(?:[1-4]|IV|I{1,3})\.?|(?:erste|zweite|dritte|vierte)[nrs]?)\s*Quartal)`;
const date = String.raw`(?:${[
  String.raw`${quarter}(?:[\s/.,-]*(?:des Jahres\s+)?20\d\d|\s?[/']\s?\d\d)`,
  String.raw`20\d\d[\s/-]*Q[1-4]`,
  String.raw`[12]\.\s*Halbjahr\s+20\d\d`,
  String.raw`(?:(?:Anfang|Mitte|Ende)\s+|\d{1,2}\.?\s+)?${month}\.?\s{1,3}20\d\d`,
  String.raw`\d{1,2}\.\s?\d{1,2}\.\s?(?:20)?\d\d`,
  String.raw`\d{1,2}[./]20\d\d`,
  String.raw`20\d\d-\d\d(?:-\d\d)?`,
  String.raw`(?:(?:Früh|Spät)?(?:jahr|sommer|herbst)|Frühling|Winter|Anfang|Mitte|Ende|Jahresende)\s+20\d\d`,
  String.raw`20\d\d`,
].join('|')})(?!\d)`;
// A date after "bis" ends a lease only when the same clause affirms one.
const letUntil = disclosure([
  String.raw`${lease}\s+(?:[^.;,]{1,30}\s+)?(?:endet|läuft|bis)|mietdauer|miet(?:vertrags)?ende|befristung|tenancy|mieter(?:in)?\s+(?:[^.;,\s]+\s+){0,3}bis`,
]);
const leaseEnd = new RegExp(String.raw`(?:\b(?:bis|until)\b(?:\s+(?:zum|einschließlich|inkl\.?|längstens|spätestens|voraussichtlich))*|\b(?:endet|ends|läuft)\b(?:\s+(?:am|mit|im|per|on|in))*|\bmiet(?:vertrags)?ende\b|\bablauf\s+des\s+(?:befristeten\s+)?${lease}(?:\s+(?:am|im|mit|per))?)\s*:?\s*(${date})(?!\s*(?:saniert|renoviert|errichtet))`, 'i');
// In "Mietvertrag der Baurechtswohnung läuft bis ...", the contract is the subject.
const rentalSubject = new RegExp(String.raw`\b${lease}\s+(?:(?!\bund\b)[^.;,]){0,30}$`, 'i');
const landEnd = new RegExp(leasedLand.source + String.raw`[\s:,-]*(?:(?:läuft|gilt|besteht)\s+(?:noch\s+)?)?` + leaseEnd.source, 'gi');
const built = String.raw`(?:bau|gesamt)?fertigstellung(?:stermin|sdatum)?|bezugsfertig|fertig(?:gestellt|\s+werdend(?:e[mnrs]?)?)|completion`;
const moveIn = String.raw`(?:wohnungs|schlüssel)?übergabe(?:termin|datum)?|beziehbar|bezugsbereit|bezugsfrei|bestands?frei|mieterfrei|leerstehend|frei(?=\s+ab\b)|verfügbar|(?:erst)?bezug(?:stermin)?|handover|available`;
const filler = String.raw`(?:[\s:,(–-]|(?:ca|vorauss)\.|(?:ca|geplant(?:e[mnrs]?)?|voraussichtlich(?:e[mnrs]?)?|erfolgt|ist|sind|wird|im|in|für|de[mnrs]|das|die|mit|ab|am|per|zum|bis|spätestens|etwa|frühestens|wohnung(?:en)?|projekt(?:e?s)?|gebäudes|from|by|for|the|is|expected|planned)\b){0,12}`;
// A new underground station also has a completion date.
const dateAfter = new RegExp(String.raw`(?<!\bU\d\s?[(:–-]?\s?|bahn[\s-]|[\wäöüß])(?:(${built})|${moveIn})\b${filler}(${date})`, 'i');
const dateBefore = new RegExp(String.raw`(${date})[\s(]+(?:geplante\s+|voraussichtliche\s+)?(?:(${built})|${moveIn}|frei(?!\s*(?:von|finanz)))\b`, 'i');

function shown(token) {
  const year = token.match(/20\d\d/)?.[0] ?? '20' + token.slice(-2);
  const range = token.match(/Q\s?[1-4]/gi)?.map(q => q.toUpperCase().replace(' ', ''));
  if (range) return range.join('–') + ' ' + year;
  const q = token.match(/([1-4]|IV|I{1,3}|(?:er|zwei|drit|vier)(?=s?te))(?:s?te[nrs]?)?\.?\s*Quartal/i)?.[1];
  if (q) return 'Q' + ({ I: 1, II: 2, III: 3, IV: 4, ER: 1, ZWEI: 2, DRIT: 3, VIER: 4 }[q.toUpperCase()] ?? q) + ' ' + year;
  return token.trim().replace(/\s+/g, ' ');
}

const months = ['jan jän', 'feb', 'mär mar', 'apr', 'mai may', 'jun', 'jul', 'aug', 'sep', 'okt oct', 'nov', 'dez dec'];
// A period is over only after its last possible month.
function over(token, now) {
  const text = shown(token).toLowerCase();
  let year = Number(text.match(/20\d\d/)?.[0] ?? '20' + text.slice(-2));
  const name = text.match(new RegExp(String.raw`\b${month}\b`, 'i'))?.[0].slice(0, 3);
  let last = Number(text.match(/q(\d) 20/)?.[1]) * 3 || (name && months.findIndex(m => m.includes(name)) + 1)
    || Number(text.match(/^20\d\d-(\d\d)/)?.[1] ?? text.match(/^(?:\d{1,2}\.\s?)?(\d{1,2})[./]/)?.[1]) || 12;
  if (/winter/.test(text)) { year++; last = 3; }
  return Date.UTC(year, last, 1) <= now;
}

// Is the whole text one date the reader can write, on a day that exists? "2028" and "Ende 2028" name no day.
/** @param {string} text */
function isDate(text) {
  if (!new RegExp(`^${date}$`, 'i').test(text)) return false;
  const iso = text.match(/^(\d{4})-(\d\d)(?:-(\d\d))?$/);
  const [day, name, year] = iso ? [iso[3], iso[2], iso[1]]
    : text.match(/^(?:(\d{1,2})(?:\.\s*|\s+))?(\d{1,2}|[a-zäöü]+)[./\s]+((?:20)?\d\d)$/i)?.slice(1) ?? [];
  if (!name) return true;
  const index = /^\d/.test(name) ? Number(name) - 1 : months.findIndex(m => m.includes(name.slice(0, 3).toLowerCase()));
  if (index < 0) return !/^\d/.test(name);
  const shownDay = new Date(Date.UTC(Number(year.slice(-2)) + 2000, index, Number(day ?? 1)));
  return shownDay.getUTCMonth() === index;
}

// Keep dates and abbreviations inside a sentence: "bis 30. Juni 2028", "im 4. Quartal 2028".
const sentence = /[;|·•\n!?]|(?<!\b\d{1,2}|\bI{1,3}|\bIV|\b(?:ca|inkl|nr|bzw|vorauss|kat))\.(?=\s+\p{Lu})/u;
const parking = String.raw`(?:(?:tief)?garagen?(?:n?platz|nstellplatz)?|(?:auto|kfz-|pkw-)?(?:stell|park)pl(?:atz|ätze)|keller(?:abteil)?|geschäftslokal)`;
const elsewhere = [
  // The parking space or the neighbours can be let while this home is vacant.
  new RegExp(String.raw`(?:^\s*(?:(?:der|die|das|ein|eine)\s+)?|,\s*(?:der|die|das)\s+)${parking}\b(?:(?!wohnung)[^,])*`, 'gi'),
  /(?:übrigen|anderen|restlichen)\s+(?:wohnungen|einheiten)[^,]*/gi,
  /\b(?:war|waren|zuletzt|bisher|früher|ehemals|vormals|previously|formerly)\b(?:(?!\b(?:ist|sind|derzeit|aktuell|noch|seit)\b)[^,])*?\bvermietet\b/gi,
];
const estimate = /möglich|erzielbar|poten[zt]i|prognos|kalkul|erwart|realistisch|(?:markt|orts)üblich|geschätzt|angenommen|durchschnitt|könn|kann|würde|bei (?:einer )?vermietung/i;
const amount = /miet(?:zins|einnahme|erlös|ertrag|e\b)/i;
const parkingRent = new RegExp(parking, 'i');

// Every match of a pattern contains one of its words. Update both together. Use single words here, as a removed
// remark leaves a space behind. A date also needs a digit.
const words = {
  parking: /garage|stellpl|parkpl|keller|geschäftslokal/,
  others: /übrigen|anderen|restlichen/,
  earlier: /vermietet/,
  indefinitelyRented: /befristet|unbestimmte|indefinite|open-ended/,
  fixedTerm: /befristet|fixed/,
  existingTenant: /miete|mietvertr|mietverh|mietzins|bestandsverh|tenan|rented|currently|until/,
  letUntil: /miet|bestandsverh|befristung|tenancy/,
  vacant: /bestandfrei|bestandsfrei|bezugsfrei|mieterfrei|leer|geräumt|mietern|bestandsrechten|vacant/,
  immediate: /sofort|available/,
  leasedLand: /baurecht|pacht|difikat|fremd|mitverkauft|eigentum|eigengrund|grundanteil|lease|rented/,
  handover: /fertig|completion|übergabe|beziehbar|bezug|leerstehend|frei|verfügbar|handover|available/,
};
const remarks = [words.parking, words.others, words.earlier];
const tenancyEnd = [words.letUntil, words.existingTenant, words.fixedTerm];

// Report only the section with the disclosure. Never send publisher text to an assistant.
/**
 * @param {Record<string, any>} ad
 * @returns {ReturnType<typeof ownerTerms> & { completion: string | null,
 *   possession: 'open_ended_tenancy' | 'fixed_term_tenancy' | 'tenancy' | 'advertised_available' | 'unknown',
 *   possession_source: string | null, vacancy_disclosed: true | null, advertised_lease_end: string | null,
 *   advertised_handover: string | null, leasehold_disclosed: true | null, leasehold_source: string | null }}
 */
function tenureFacts(ad, now = Date.now()) {
  const fields = ['title', 'description', 'purchase_description', 'special_features', 'available_from'];
  const texts = fields.map(key => [ad[key]].flat().filter(text => typeof text === 'string'));
  const all = lower(texts.flat().join('\n'));
  const clauses = fields.flatMap((key, i) => texts[i]
    .flatMap(text => {
      const line = text.replace(/[^\S\n]+/g, ' ');
      // Portals can put a rent on the line below its label.
      return (/\n\s*(?:€|eur)/i.test(line) ? line.replace(/\s*\n\s*(?=(?:€|eur)\s*\d)/gi, ' ') : line).split(sentence);
    }).map(text => ({ key, text, low: lower(text) })));
  const used = remarks.map(list => list.test(all));
  const current = clauses.map(({ key, text, low }) => ({ key, low,
    text: elsewhere.reduce((rest, p, i) => used[i] && remarks[i].test(low) ? rest.replace(p, ' ') : rest, text) }));
  /** @type {(pattern: RegExp, list: RegExp, rows?: typeof current) => string | undefined} */
  const find = (pattern, list, rows = current) => list.test(all)
    ? rows.find(({ text, low }) => list.test(low) && pattern.test(text))?.key : undefined;
  const status = ad.availability_status;
  const open = status === 'rented_unbefristet' ? 'availability_status' : find(indefinitelyRented, words.indefinitelyRented);
  let end = null, dated;
  for (const { key, text, low } of current) {
    if (!tenancyEnd.some(list => list.test(low))) continue;
    // Remove the handover and land deadlines in place. The tenancy may end on the same date.
    const tenancy = text.replace(dateAfter, ' ').replace(landEnd, (term, _date, offset, clause) =>
      rentalSubject.test(clause.slice(0, offset)) ? term : ' ');
    const found = [letUntil, existingTenant, fixedTerm].some(p => p.test(tenancy)) && tenancy.match(leaseEnd);
    if (found) { end = shown(found[1]); dated = key; break; }
  }
  const fixed = status === 'rented_befristet' ? 'availability_status' : find(fixedTerm, words.fixedTerm) || dated;
  const explicit = status === 'vacant' ? 'availability_status' : find(vacant, words.vacant);
  // A stated rent alone is weaker evidence than a promise of vacant handover.
  const rented = status === 'rented' ? 'availability_status' : current.find(({ text, low }) => {
    const said = words.existingTenant.test(low) && text.match(existingTenant)?.[0];
    return said && (!amount.test(said) || (!explicit && !estimate.test(text) && !(/^miete\b/i.test(said) && parkingRent.test(text))));
  })?.key;
  const land = ad.leasehold === true || ad.ownership === 'leasehold' ? 'ownership' : find(leasedLand, words.leasedLand, clauses);

  const field = typeof ad.available_from === 'string' ? ad.available_from.trim() : '';
  let completion = null, handover = null;
  for (const { key, text, low } of current) {
    if (key !== 'available_from' && !(/\d/.test(text) && words.handover.test(low))) continue;
    const after = (key === 'available_from' ? 'Verfügbar ' + text : text).match(dateAfter);
    const before = after ? null : text.match(dateBefore);
    const token = after?.[2] ?? before?.[1];
    if (!token || (over(token, now) && key !== 'available_from')) continue;
    const period = /^(?:Q|20\d\d(?!-\d)|\D+\s20\d\d$)/i.test(shown(token)) && !new RegExp(month + String.raw`\.?\s`, 'i').test(token);
    if (!over(token, now) && (after?.[1] || before?.[2] || period)) completion ??= shown(token);
    else handover ??= shown(token);
  }
  // Never drop a quarter just because the publisher left out the year.
  if (!completion && !handover && new RegExp('^(?:ab\\s+)?' + quarter + '$', 'i').test(field)) {
    completion = shown(field.replace(/^ab\s+/i, '') + ' 2000').slice(0, 2) + ', year not stated';
  }
  const immediately = /^(?:ab )?sofort\b/i.test(field) ? 'available_from' : find(immediate, words.immediate);
  const past = handover && over(handover, now);
  if (past && (explicit || immediately)) handover = null;
  const available = explicit || immediately;
  // A building dated to a later year does not exist yet, and in its first three months hardly any of that year do.
  // Old buildings can carry the year of their renovation.
  const recently = new Date(now - 90 * 86400000).getUTCFullYear();
  if (!completion && !available && ad.year_built > recently && !/altbau/i.test(ad.title ?? '')) {
    completion = handover && !past ? handover : String(ad.year_built);
  }
  return {
    ...ownerTerms(ad),
    completion,
    possession: open ? 'open_ended_tenancy' : fixed ? 'fixed_term_tenancy' : rented ? 'tenancy'
      : available ? 'advertised_available' : 'unknown',
    possession_source: open || fixed || rented || available || null,
    vacancy_disclosed: explicit && !open && !fixed && !rented ? true : null,
    advertised_lease_end: open ? null : end,
    advertised_handover: completion || handover || (immediately ? 'sofort' : null),
    leasehold_disclosed: land ? true : null, leasehold_source: land ?? null,
  };
}

module.exports = { existingTenant, fixedTerm, indefinitelyRented, isDate, leasedLand, restrictedUse, tenureFacts, wordLists: [
  ...ownerWords, ...elsewhere.map((pattern, i) => [pattern, remarks[i]]),
  [indefinitelyRented, words.indefinitelyRented], [fixedTerm, words.fixedTerm], [existingTenant, words.existingTenant],
  [letUntil, words.letUntil], [vacant, words.vacant], [immediate, words.immediate], [leasedLand, words.leasedLand],
  [dateAfter, words.handover], [dateBefore, words.handover],
] };
