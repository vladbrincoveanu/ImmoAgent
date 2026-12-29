import type { Document } from 'mongodb';

// Scope to the advertiser's prose. Imported district statistics, contact blocks
// and other ads on the same portal page are not evidence about the apartment.
// "2. und 3. Stock" names two floors.
const level = /(?<!ab dem |ab |bis zum |vom )\b(?:(\d{1,2})\.\s*(?:und|bis|oder|[-–/&+])\s*)?(\d{1,2})\.\s*(?:liftstock|stock(?:werk)?|obergescho(?:ss|ß)|og|etage)\b/gi;
export const floorWords = String.raw`(?:stock(?:werk)?\b|gescho(?:ss|ß)|etage(?!nheizung)|parterre|souterrain|mezzanin|\b(?:EG|OG|DG)\b)`;
const floorWord = new RegExp(floorWords, 'i');
const lift = /(?:\bliftstock\b|\d\.\s*liftstock\b|(?<!nicht )\bmit (?:dem |einem )?(?:personen)?(?:lift|aufzug)\b|\b(?:hat|besitzt|verfügt über) einen (?:personen)?(?:lift|aufzug)\b|\b(?:personen)?(?:lift|aufzug)\s*(?::\s*ja|(?:ist )?(?:vorhanden|verfügbar)|zum |zugang))/i;
const noLift = /(?:\b(?:ohne|kein(?:en)?) (?:personen)?(?:lift|aufzug)\b|(?:lift|aufzug)(?: vorhanden| verfügbar)?\s*:?\s*nein\b|(?:lift|aufzug)\b(?!\s*:?\s*(?:ja|vorhanden|verfügbar)\b)[^.!?,;|\n]{0,25}\bnicht vorhanden\b)/i;
const heating = /\b(?:fu(?:ß|ss)bodenheizung|fernwärme|gastherme|infrarotheizung|gas(?:etagen)?heizung|zentralheizung|luft(?:-wasser)?wärmepumpe|wärmepumpe|erdwärme)\b/gi;
// "Fernwärme und Lift geplant" plans the lift, "Fernwärme und Fußbodenheizung geplant" both systems.
const planned = new RegExp(String.raw`^(?:(?! (?:und|mit|sowie) (?!${heating.source}))[^.!?,;\n]){0,45}\b(?:geplant|möglich|vorgesehen)\b`, 'i');
const amount = /^(?:\s|:|derzeit |ca\. |rund |beträgt |monatlich |inkl\.? ust\.?|brutto)*(?:€|eur)?\s*(\d{1,4}(?:[.,]\d{1,2})?)(?![.,]?\d)\s*(?:,[-–]+)?\s*(€|eur)?/i;

const vat = String.raw`(?:ust|mwst|umsatzsteuer|mehrwertsteuer)\b\.?`;
const including = String.raw`(?:inkl\.?|inklusive|samt|mit)`;
const reserve = String.raw`(?:der )?(?:(?:reparatur|instandhaltungs)?rücklagen?|rr)\b`;
// "Betriebskosten inkl. Rücklage", "Betriebskosten, Steuer und RR" and "Betriebskosten (inkl. USt.)" qualify the amount after them.
const qualifier = new RegExp(String.raw`^\s*(?:\(?${including} ${vat}\)?|(?:, (?:steuern?|${vat}))? ?\(?((?:${including}|und) ${reserve})(?: und ${vat})?\)?)(?=[\s:])`, 'i');
const reserveAfter = new RegExp(String.raw`^(?:monatlich |(?:pro |\/ ?)monat |mtl\.? )?\(?${including} ${reserve}`, 'i');

// "10 % Umsatzsteuer auf die Betriebskosten: 14,35 €" states the tax alone.
const taxOn = new RegExp(String.raw`${vat}\s+(?:auf|für|von) (?:die |den )?$`, 'i');
// In "EUR 264,60 Betriebskosten EUR 25,47 Betriebskosten Lift" each amount belongs to the label behind it.
// A colon after the label claims the amount that follows.
const amountFirst = /(?:€|eur)\s*\d{1,4}(?:,\d{1,2})?\s*$/i;
const nextLabel = new RegExp(String.raw`^(?:betriebskosten\b|${vat})`, 'i');
// "Gesamt: 273,51 € monatlich inklusive Rücklage" is the whole bill.
const totalBill = new RegExp(String.raw`\bgesamt\s*:\s*(\d{2,4}(?:,\d{1,2})?)\s*(?:€|eur)\s+(?:monatlich|pro monat) ${including} ${reserve}`, 'gi');

function monthlyCosts(text: string) {
  // A reserve fund balance or price per square metre is not a monthly charge.
  const bill = new Set<number>();
  const totals = new Set([...text.matchAll(totalBill)].map(m => Number(m[1].replace(',', '.'))));
  const costs = new Set<number>();
  for (const match of text.matchAll(/\b(monatliche (?:gesamt)?(?:vorschreibung|belastung|kosten)|betriebskosten)(?=[\s:,€\d])/gi)) {
    const before = text.slice(Math.max(0, match.index! - 40), match.index);
    if (taxOn.test(before)) continue;
    const rest = text.slice(match.index! + match[0].length, match.index! + match[0].length + 130);
    const qualified = rest.match(qualifier);
    const labelled = qualified ? rest.slice(qualified[0].length)
      : /^monatliche/i.test(match[1]) ? rest.replace(/^ inklusive [^:.€0-9]{1,65}: */i, '') : rest;
    const value = labelled.match(amount);
    if (!value || (!value[2] && !/€|eur/i.test(value[0]))) continue;
    const euros = Number(value[1].replace(',', '.'));
    const after = labelled.slice(value[0].length).trimStart();
    if (!/^\s*:/.test(rest) && amountFirst.test(before) && nextLabel.test(after)) continue;
    if (!(euros >= 10 && euros < 5000) || /^(?:netto|exkl|zzgl|pro m(?!on)|\/\s*m(?!on)|jährlich|pro jahr)/i.test(after)) continue;
    if (/^monatliche/i.test(match[1]) || qualified?.[1] || reserveAfter.test(after)) bill.add(euros);
    else costs.add(euros);
  }
  const stated = totals.size ? totals : bill;
  return { bill: stated.size === 1 ? [...stated][0] : null, costs: costs.size === 1 ? [...costs][0] : null };
}

export function statedLift(text: string) {
  if (noLift.test(text)) return false;
  if (lift.test(text)) return true;
}

export function advertisedFacts(ad: Document) {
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
  if (ad.lift_present == null) {
    const claim = statedLift(text);
    if (claim != null) row.lift_present = claim;
  }
  for (const field of ['heating', 'heating_type']) {
    if (ad[field] && (!/[a-zäöü]/i.test(ad[field]) || /heizungheizungsart/i.test(ad[field]))) row[field] = null;
  }
  if (!(ad.heating && row.heating !== null || ad.heating_type && row.heating_type !== null)) {
    const systems = [...text.matchAll(heating)].filter(m => !/\b(?:kein(?:e[mnrs]?)?|ohne)\s+$/i.test(text.slice(0, m.index)) &&
      !planned.test(text.slice(m.index! + m[0].length))).map(m => m[0]);
    if (systems.length) row.heating = [...new Set(systems)].join(', ');
  }
  const { bill, costs } = monthlyCosts(text);
  if (ad.monthly_charges_eur == null && bill != null) row.monthly_charges_eur = bill;
  if (costs != null && costs !== (ad.monthly_charges_eur ?? bill) && (ad.betriebskosten == null || ad.betriebskosten_estimated)) {
    row.betriebskosten = costs;
    row.betriebskosten_estimated = false;
  }
  return row;
}
