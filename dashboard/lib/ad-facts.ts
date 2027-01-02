import type { Document } from 'mongodb';

// Scope to the advertiser's prose. Imported district statistics, contact blocks
// and other ads on the same portal page are not evidence about the apartment.
// "2. und 3. Stock" names two floors.
const level = /(?<!ab dem |ab |bis zum |vom )\b(?:(\d{1,2})\.\s*(?:und|bis|oder|[-–/&+])\s*)?(\d{1,2})\.\s*(?:liftstock|stock(?:werk)?|obergescho(?:ss|ß)|og|etage)\b/gi;
export const floorWords = String.raw`(?:stock(?:werk)?\b|gescho(?:ss|ß)|etage(?!nheizung)|parterre|souterrain|mezzanin|\b(?:EG|OG|DG)\b)`;
const floorWord = new RegExp(floorWords, 'i');
const lift = /(?:\bliftstock\b|\d\.\s*liftstock\b|(?<!nicht )\bmit (?:dem |einem )?(?:personen)?(?:lift|aufzug)\b|\b(?:hat|besitzt|verfügt über) einen (?:personen)?(?:lift|aufzug)\b|\b(?:personen)?(?:lift|aufzug)\s*(?::\s*ja|(?:ist )?(?:vorhanden|verfügbar)|zum |zugang))/i;
const noLift = /(?:\b(?:ohne|kein(?:en)?) (?:personen)?(?:lift|aufzug)\b|(?:lift|aufzug)(?: vorhanden| verfügbar)?\s*:?\s*nein\b|(?:lift|aufzug)\b(?!\s*:?\s*(?:ja|vorhanden|verfügbar)\b)[^.!?,;|\n]{0,25}\bnicht vorhanden\b)/i;
// Portals tick "Lift" as soon as an ad mentions one, also for "Lift kommt 2028" and "Einbau eines Aufzugs geplant".
const elevator = String.raw`(?:personen)?(?:lift|aufzug)(?:e?s)?`;
const plannedLift = new RegExp([
  String.raw`\b${elevator}\s+kommt\b|\blifteinbau (?:bis|ab|geplant)\b`,
  String.raw`\b(?:${elevator}|liftausbau) (?:für das gebäude |im zuge [^.!?,;\n]{3,60} )?(?:ist |sind )?(?:auch |bereits |schon |derzeit )*(?:in planung|geplant|vorgesehen|bewilligt|genehmigt)\b`,
  String.raw`\b(?:einbau|errichtung) (?:eines|des) (?:barrierefreien |neuen )?${elevator}\b(?: in alle stockwerke)?(?: ist| sind| wird)?(?: bereits| schon)?(?: seitens der verkäufer(?:in|seite)?)?(?: binnen \d+ monaten[^.!?,;\n]{0,30})? (?:geplant|vorgesehen|genehmigt|bewilligt|zugesagt|zugesichert)\b`,
  String.raw`\b${elevator} (?:wird|soll) (?:zu einem späteren zeitpunkt|später|noch|demnächst|künftig|in kürze|bis )`,
  // "Wurde eingebaut" is done. "Wird eingebaut" is not.
  String.raw`\b(?:wird|werden)\b[^.!?;\n]{0,60}\bein ${elevator} (?:eingebaut|errichtet|nachgerüstet)\b`,
  String.raw`\b${elevator}\b[^.!?;\n]{0,50} (?:wird|werden) (?:aktuell |derzeit |bis [^.!?;\n]{4,25} )?(?:eingebaut|errichtet|nachgerüstet)\b`,
  String.raw`\bzukünftiger ausbau\b[^.!?;\n]{0,40} einbau eines ${elevator}\b`,
].join('|'), 'i');
const heating = /\b(?:fu(?:ß|ss)bodenheizung|fernwärme|gastherme|infrarotheizung|gas(?:etagen)?heizung|zentralheizung|luft(?:-wasser)?wärmepumpe|wärmepumpe|erdwärme)\b/gi;
// "Fernwärme und Lift geplant" plans the lift, "Fernwärme und Fußbodenheizung geplant" both systems.
const planned = new RegExp(String.raw`^(?:(?! (?:und|mit|sowie) (?!${heating.source}))[^.!?,;\n]){0,45}\b(?:geplant|möglich|vorgesehen)\b`, 'i');
// "belaufen sich derzeit auf ca." and "ab 01/2026" can stand between the label and its amount.
const lead = String.raw`(?:[\s:()–-]|(?:derzeit|dzt\.?|aktuell|gegenwärtig|ca\.?|rund|etwa|beträgt|betragen|(?:belaufen|beläuft) sich|auf|von|ab|monatlich|brutto|vorschreibung|liegen bei|in (?:der )?höhe von|der hausverwaltung|laut (?:jänner|februar|märz|april|mai|juni|juli|august|september|oktober|november|dezember)|laut den vorliegenden angaben|laut vorschreibung für das jahr|(?:ins)?gesamt|nur|netto|für die wohnung|wohnung|\(stand [^)€]{4,20}\))(?=[\s:€\d])` +
  String.raw`|inkl\.? (?:ust|mwst)\.?|(?:0?[1-9]|1[0-2])\/20\d\d|20\d\d(?!\d|[.,]\d|\s*(?:€|eur)(?!\s*\d)))*`;
const sum = String.raw`(\d{1,2}\.\d{3}(?:,\d{1,2})?|\d{1,4}(?:[.,]\d{1,2})?)(?![.,]?\d)`;
const amount = new RegExp(String.raw`^${lead}(?:€|euro?)?\s*${sum}\s*(?:,[-–]+)?\s*(€|euro?)?`, 'i');
const money = String.raw`(?:(?:€|eur(?:o)?)\s*(\d{1,4}(?:,\d{1,2})?)(?![.,]?\d)|(?<![\d.,])(\d{1,4}(?:,\d{1,2})?)\s*(?:€|eur(?:o)?\b))`;
const number = (value: string) => Number(value.replace(/\.(?=\d{3})/, '').replace(',', '.'));

const vat = String.raw`(?:ust|mwst|umsatzsteuer|mehrwertsteuer)\b\.?`;
const including = String.raw`(?:inkl\.?|inklusive|samt|mit)`;
// "inklusive Heizung, Warmwasser und Rücklage" and "inkl. BK+Rücklage"
const items = String.raw`(?:(?:bk|heizung|(?:warm)?wasser|lift|haus|verwaltung|betriebskosten|verwaltungskosten|steuern?)(?:\s?[,+]\s?| und )){0,4}`;
const reserve = String.raw`(?:der )?(?:(?:reparatur|instandhaltungs)?(?:rücklagen?|fonds|umlage)|rr)\b`;
// "Betriebskosten inkl. Rücklage", "Betriebskosten, Steuer und RR" and "Betriebskosten (inkl. USt.)" qualify the amount after them.
// So does "Betriebskosten inkl. Rücklage sowie Akonto Heizung: EUR 393".
// "Betriebskosten (inkl. Heizung, Warmwasser, Garage & USt.)" stay without the reserve.
const services = String.raw`(?:(?:heizung|warmwasser|lift|garage|${vat})(?:\s?[,+&]\s?| und )?){1,5}`;
const qualifier = new RegExp(String.raw`^(?: für die wohnung)?\s*(?:(?:, (?:steuern?|${vat}))? ?\(?((?:${including}|und) ${items}${reserve})(?: und (?:steuern?\b|${vat})|(?:\s?\+\s?(?:lift|${vat}))+| und (?:lift|aufzugs)kosten| sowie [^:.€0-9]{1,60}(?=:))?\)?|\(?${including} ${services}\)?)(?=[\s:])`, 'i');
const reserveAfter = new RegExp(String.raw`^(?:${including} ${vat})?[.,;(]? ?davon ${reserve}|^(?:(?:monatlich |(?:pro |\/ ?)monat |mtl\.? )?\(?(?:bereits )?${including}|und inkludieren[^.€0-9]{0,60}) ${items}${reserve}|^(?:${including} ${vat} ?)?\((?:bk|betriebskosten), ${items}${reserve}|^${including} ${vat}, einschließlich ${reserve}`, 'i');
const reserveOnTop = new RegExp(String.raw`^\(?(?:exkl\.?|zzgl\.?|zuzüglich) ${reserve}`, 'i');
const madeUp = new RegExp(String.raw`^setzen sich (?:wie folgt )?zusammen aus\b(?:[^.!?\n]|\.(?=\d)){0,60}?${reserve}`, 'i');
// "179,85 € zzgl. 10% USt." is net. Running costs carry 10% VAT.
const plusVat = new RegExp(String.raw`^(?:zzgl\.?|zuzüglich|exkl\.?|\+|plus) (?:10 ?% ?)?${vat}`, 'i');

// "10 % Umsatzsteuer auf die Betriebskosten: 14,35 €" states the tax alone.
const taxOn = new RegExp(String.raw`${vat}\s+(?:auf|für|von) (?:die |den )?$`, 'i');
// In "EUR 264,60 Betriebskosten EUR 25,47 Betriebskosten Lift" each amount belongs to the label behind it.
// A colon after the label claims the amount that follows.
const amountFirst = /(?:€|eur)\s*\d{1,4}(?:,\d{1,2})?\s*$/i;
const nextLabel = new RegExp(String.raw`^(?:betriebskosten\b|${vat})`, 'i');
// "Gesamt: 273,51 € monatlich inklusive Rücklage" is the whole bill. So is a sum before or behind its parts: "Rücklage: € 21,30 Gesamt: € 216,55".
// So is the last amount of a list: "Betriebskosten EUR 34,97 20% USt. EUR 170,74 gesamt" and "* Instandhaltung: € 78 * Summe: € 254 monatlich".
const totalBill = new RegExp(String.raw`\bgesamt\s*:\s*(\d{2,4}(?:,\d{1,2})?)\s*(?:€|eur)\s+(?:monatlich|pro monat) ${including} ${reserve}` +
  String.raw`|(?:rücklagen?(?:betrag)?|fonds|darlehen)\b[^\n]{0,60}?\b(?:gesamt|in summe|total)\b(?:[\s:/]|dzt\.?|pro monat|monatlich|monat|brutto)*(?:€|eur)\s*(\d{2,4}(?:,\d{1,2})?)(?![.,]?\d)` +
  String.raw`|\bgesamt\s*:\s*(?:€|eur)\s*(\d{2,4}(?:,\d{1,2})?)\s*,?\s*bestehend aus` +
  String.raw`|\bust\b\.?(?: ?\(10 ?%\))?[\s-]*(?:(?:€|eur)\s*)?(\d{2,4},\d{2})\s*gesamt\b(?!\s*(?:€|eur|\d))` +
  String.raw`|(?:rücklagen?|instandhaltung)\s*:?\s*(?:€|eur)\s*\d{1,3}(?:,\d{1,2})?\s*\n\W*(?:gesamt|summe)\s*:\s*(?:€|eur)\s*(\d{2,4}(?:,\d{1,2})?)(?![.,]?\d)\s*(?:brutto|monatlich|pro monat)`, 'gi');

// The bill of a garage that comes with the home: "Gesamtvorschreibung Wohnung: EUR 143,71 … Gesamtvorschreibung Garage: EUR 50,88".
const garageBill = /\bgesamtvorschreibung (?:garagen?(?:stell)?(?:platz|box)?|stellplatz): (?:€|eur) ?(\d{1,3},\d{2})/i;
// "EUR 590,98 … für die Wohnung und EUR 75,77 … für den Parkplatz"
const parkingBill = /\bfür die wohnung und (?:€|eur) ?(\d{1,3},\d{2})(?:[^.\n]|inkl\.){0,60}? für den (?:tiefgaragen-?|garagen)?(?:park|stell)?platz\b/i;

// "BK + USt. + Reparatur Rücklage: 151,84 Euro"
const reserveAdded = new RegExp(String.raw`\b(?:bk|betriebskosten)(?: ?\+ ?(?:${vat}|lift))* ?\+ ?(?:(?:reparatur|instandhaltungs)[- ]?)?rücklagen?\s*:\s*${money}`, 'giu');
// "WE-Rücklage: € 15,00 p.M." and "Instandhaltungsrücklage inkl. Lift EUR 72,57", not a balance or the share inside a bill.
const reserveKind = String.raw`(?:(?:we|rep\.?|reparatur|instandhaltungs|erhaltungs)[- ]?)`;
const statedReserve = new RegExp(String.raw`(?<!\p{L}|${reserveKind}|(?:${including}|\+|davon|stand der|lift|garagen?) (?:der )?)${reserveKind}?(?:rücklagen?(?:beitrag|betrag)?|fonds)` +
  String.raw`(?: wohnung| inkl\.? lift)?\s*[:=]?\s*${money}(?!\s*(?:,-+\s*)?(?:\/(?! ?mon)|pro (?!monat)|je |bis\b|[-–]\s?(?:€|eur|\d)|jährlich|p\. ?a\.))`, 'giu');

/** The monthly payment into the reserve fund. Two amounts can belong to two homes. More than € 4 per m² is a balance. */
function monthlyReserve(text: string, area: unknown) {
  const found = new Set([...text.matchAll(statedReserve)].map(m => number(m[1] ?? m[2])).filter(euros => euros >= 5));
  const [euros] = found;
  return found.size === 1 && euros <= (typeof area === 'number' && area > 0 ? area * 4 : 400) ? euros : null;
}

function monthlyCosts(text: string) {
  // A reserve fund balance or price per square metre is not a monthly charge.
  const bill = new Set<number>();
  const totals = new Set([...text.matchAll(totalBill)].map(m => number(m.slice(1).find(Boolean)!)));
  const costs = new Set<number>();
  for (const match of text.matchAll(/\b(monatlichen? (?:gesamt)?(?:vorschreibung|belastung|kosten)|monatsvorschreibung|vorschreibung gesamt|gesamt ?vorschreibung(?:en)?|gesamtbruttobetriebskosten|(?:haus)?betriebskosten|bk-vorschreibung)(?=[\s:,€\d])/gi)) {
    const before = text.slice(Math.max(0, match.index! - 40), match.index);
    if (taxOn.test(before)) continue;
    const whole = /^(?:monat|gesamt|vorschreibung)/i.test(match[1]);
    const rest = text.slice(match.index! + match[0].length, match.index! + match[0].length + 130);
    const unlabelled = whole ? rest.replace(/^ (?:inklusive [^:.€0-9]{1,65}: *|für (?:die )?(?:haus)?betriebskosten und \S*(?:rücklage|fonds)(?= ))/i, '') : rest;
    const qualified = unlabelled === rest ? rest.match(qualifier) : null;
    const labelled = qualified ? rest.slice(qualified[0].length) : unlabelled;
    const value = labelled.match(amount);
    if (!value || (!value[2] && !/€|eur/i.test(value[0]))) continue;
    const after = labelled.slice(value[0].length).trimStart().replace(/^für die wohnung\b\s*/i, '');
    // "Monatliche Kosten: € 85 für Heizung" is one part of the bill. "Für nähere Informationen" starts a new sentence.
    if (whole && /^für (?!nähere |weitere |fragen |rückfragen )/i.test(after)) continue;
    const net = !whole && plusVat.test(after);
    if (!net && /\bnetto\b/i.test(value[0])) continue;
    const euros = net ? Math.round(number(value[1]) * 110) / 100 : number(value[1]);
    if (!/^\s*:/.test(rest) && amountFirst.test(before) && nextLabel.test(after)) continue;
    if (!(euros >= 10 && euros < 5000) || !net && !reserveOnTop.test(after) && /^(?:netto|exkl|zzgl|pro m(?!on)|\/\s*m(?!on)|jährlich|pro jahr)/i.test(after)) continue;
    if ((whole || (/^,? ?bestehend aus/i.test(after) || madeUp.test(after))) && !reserveOnTop.test(after) || qualified?.[1] || reserveAfter.test(after)) bill.add(euros);
    else costs.add(euros);
  }
  for (const match of text.matchAll(reserveAdded)) bill.add(number(match[1] ?? match[2]));
  const stated = totals.size ? totals : bill;
  return { bill: stated.size === 1 ? [...stated][0] : null, costs: costs.size === 1 ? [...costs][0] : null };
}

// Owners of a building repay its renovation loan every month, and the buyer goes on paying.
const debt = String.raw`(?:(?:sanierungs|rücklagen|instandhaltungs|reparatur)?darlehens?(?:raten?|rückzahlung(?:en)?|tilgung)?|sanierungskredit(?:raten?)?)`;
const loans = [
  // "Darlehen: EUR 85,92" and "Sanierungsdarlehen (Garage & Terrassen): € 52,76"
  String.raw`\b${debt}\b(?:\s*\([^)€\d]{0,40}\)|\s\p{Lu}[\p{L} ]{0,30}(?=:))?\s*(?::|beträgt)?\s*(?:ca\.\s*)?${money}`,
  String.raw`\b${debt}\b[^.!?\n€\d]{0,100}\b(?:monatlich|mtl\.?)\s*${money}`,
  String.raw`${money}\s*(?:pro monat |monatlich )?${debt.replace('darlehens?(?:raten?|rückzahlung(?:en)?|tilgung)?', 'darlehensr(?:aten?|ückzahlung(?:en)?)')}\b(?!\s*:)`,
  String.raw`(?:sanierung|darlehen|kredit)[^€]{0,160}?${money}\s*(?:an )?zusätzlichen monatlichen kosten`,
].map(source => new RegExp(source, 'giu'));
const settled = /(?<!nicht )\b(?:vom|von der|durch den|durch die) verkäufer(?:in|seite)?\b(?![^.\n]{0,60}\bnicht\b)|verkäufer(?:in|seite)?\s+(?:übernimmt|trägt|zahlt|tilgt)(?!\s+(?:\S+\s+){0,3}nicht\b)/i;
const perYear = /^\s*(?:,[-–]+\s*)?(?:jährlich|(?:pro|im) jahr|\/ ?jahr|p\. ?a\.)/i;
// A financing example shows the buyer's own mortgage.
const otherLoan = /finanzierungs(?:beispiel|vorschlag|rechnung)|eigen(?:mittel|kapital)\s*:?\s*(?:ca\.?\s*)?(?:€|eur|\d)|finanzier[^.\n]{0,60}$|jährliche[nr]?\s+$/i;
const extraCharge = /\b(?:zzgl\.?|zuzüglich)\s+(?:\p{L}+\s+){0,2}$/iu;
const onTop = /\bhinzu\b|\bdazu\b|\bzusätzlich/i;
const partOfBill = new RegExp(String.raw`(?:\b${including}|\bin den) (?:[\p{L}&.,-]+ ){0,4}$|"?sonstiges"?\s*:?[\s-]*$`, 'iu');
const listed = /\bgesamt(?:vorschreibung)?\b[^.\n]{0,20}(?:€|eur|\d)|\btotal\b|\bin summe\b|bestehend aus|setzt sich/i;

// Is the loan one of the amounts that add up to the bill?
function addsUp(bill: number, loan: number, nearby: string) {
  let sums = [loan];
  const others = [...nearby.matchAll(new RegExp(money, 'gi'))].map(m => number(m[1] ?? m[2])).filter(n => n !== loan);
  for (const other of others.slice(0, 10)) sums = [...sums, ...sums.map(sum => sum + other)];
  return sums.some(sum => sum > loan && Math.abs(sum - bill) < 1);
}

/** The monthly loan rate on top of the bill. Zero if the bill contains it or the seller pays it off. */
function buildingLoan(text: string, bill?: number | null) {
  for (const pattern of loans) for (const match of text.matchAll(pattern)) {
    const euros = number(match[1] ?? match[2]);
    const end = match.index! + match[0].length;
    const before = text.slice(Math.max(0, match.index! - 200), match.index);
    const after = text.slice(end, end + 200);
    if (euros >= 2000 || perYear.test(after) || partOfBill.test(before) && bill == null || otherLoan.test(before)) continue;
    const nearby = before + match[0] + after;
    if (settled.test(after) || bill != null && (partOfBill.test(before) || addsUp(bill, euros, nearby) ||
      listed.test(before + match[0] + after.slice(0, 120)) && !extraCharge.test(before) && !onTop.test(before.slice(-60) + match[0] + after.slice(0, 40)))) return 0;
    return euros;
  }
}

// Keep the surrounding words when a publisher adds “mit Lift” or “ohne Aufzug”
// inside an existing sentence. Use the same evidence as advertisedFacts.
export function withoutLiftClaim(sentence: string, keepComma = false) {
  const claim = sentence.match(noLift) ?? sentence.match(lift) ?? sentence.match(plannedLift);
  // A planned installation can span other terms, including an amount or a date.
  if (!claim || /\d/.test(claim[0])) return sentence;
  // Remove a separator next to the claim, not colons or dashes in the remaining terms.
  const left = sentence.slice(0, claim.index).replace(/(?:\b(?:verfügt über|hat|besitzt) |[:–—-]\s*)$/i, '').trimEnd();
  const right = sentence.slice(claim.index! + claim[0].length).replace(/^(?: vorhanden\b)?\s*[:–—-]?/i, '').trimStart();
  const before = left.replace(/,$/, '').trimEnd();
  const after = right.replace(/^,\s*/, '');
  // A comma beside the claim may already have separated two features.
  const join = keepComma && (left.endsWith(',') || right.startsWith(',')) ? ', ' : ' ';
  // “ohne Aufzug und mit Balkon” and “mit Balkon und ohne Aufzug” both leave “mit Balkon”.
  // Remove only one conjunction so a list of other features stays intact.
  const rest = /^und /i.test(after) ? before + join + after.slice(4) : before.replace(/ und$/i, '') + join + after;
  const words = rest.replace(/\( \)/g, '').trim().replace(/,? +(?=[.!?;|,])/g, '').replace(/,$/, '');
  return /^[.!?;|]+$/.test(words) ? '' : words;
}

export function advertisedFacts(ad: Document, unfinished = false) {
  const text = [ad.title, ad.purchase_description || ad.description].join('\n').replace(/[ \t\u00a0\u202f]+/g, ' ');
  const row: Document = {};
  if (ad.floor == null && ad.floor_level == null) {
    const levels = new Set([...text.matchAll(level)].flatMap(m => [m[1] ?? m[2], m[2]]).map(Number));
    const duplex = text.match(/\bEG\s*\+\s*(\d{1,2})\.\s*OG\b/i);
    if (duplex) row.floor = 'EG + ' + duplex[1] + '. OG';
    else if (levels.size === 1) row.floor = [...levels][0];
    else if (!levels.size && /\b(?:liegt|befindet sich|wohnung) im erdgescho(?:ss|ß)(?!\w)/i.test(text)) row.floor = 0;
    else if (!levels.size && /\bdachgescho(?:ss|ß)(?:wohnung)?(?!\w)/i.test(ad.title ?? '')) row.floor = 'Dachgeschoss';
    // "Im dritten Stock" or two floors: the ad states a floor that we cannot read.
    else if (levels.size || floorWord.test(text)) row.floors_unclear = true;
  }
  if (noLift.test(text) || !unfinished && plannedLift.test(text) && !lift.test(text)) row.lift_present = false;
  else if (ad.lift_present == null && lift.test(text)) row.lift_present = true;
  for (const field of ['heating', 'heating_type']) {
    if (ad[field] && (!/[a-zäöü]/i.test(ad[field]) || /heizungheizungsart/i.test(ad[field]))) row[field] = null;
  }
  if (!(ad.heating && row.heating !== null || ad.heating_type && row.heating_type !== null)) {
    const systems = [...text.matchAll(heating)].filter(m => !/\b(?:kein(?:e[mnrs]?)?|ohne)\s+$/i.test(text.slice(0, m.index)) &&
      !planned.test(text.slice(m.index! + m[0].length))).map(m => m[0]);
    if (systems.length) row.heating = [...new Set(systems)].join(', ');
  }
  const { bill, costs } = monthlyCosts(text);
  if (ad.monthly_charges_eur == null && bill != null) {
    const garage = ad.parking_treatment === 'required_extra' && text.match(garageBill) || ad.parking_treatment !== 'optional' && text.match(parkingBill);
    row.monthly_charges_eur = garage ? Math.round((bill + number(garage[1])) * 100) / 100 : bill;
  }
  // Some portals store the running costs without the 10 percent VAT that the text includes.
  const gross = costs != null && ad.betriebskosten > 0 && Math.abs(costs - ad.betriebskosten * 1.1) < .02;
  if (costs != null && costs !== (ad.monthly_charges_eur ?? bill) && (ad.betriebskosten == null || ad.betriebskosten_estimated || gross)) {
    row.betriebskosten = costs;
    row.betriebskosten_estimated = false;
  }
  const reserve = ad.ruecklage_eur_month == null && ad.monthly_charges_eur == null && bill == null ? monthlyReserve(text, ad.area_m2) : null;
  if (reserve != null) row.ruecklage_eur_month = reserve;
  const loan = buildingLoan(text, ad.monthly_charges_eur ?? bill);
  if (loan != null) row.building_loan_eur_month = loan;
  return row;
}
