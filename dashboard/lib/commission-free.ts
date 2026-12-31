import type { Document } from 'mongodb';

// The scorer historically wrote false when no percentage was available.
// A positive fee or a conflicting fee disclosure always wins over a claim.
const fee = String.raw`(?:käufer|kunden|makler|vermittlungs)?(?:provision|courtage)\b`;
const free = String.raw`(?:käufer|kunden|makler)?(?:provisions?|courtage)[ -]?frei(?:e[mnrs]?)?(?:\b|(?=_))`;
const buyer = String.raw`für\s+(?:(?:den|die)\s+)?käufer`;
const unit = String.raw`(?:%|€|eur\b)`;
const zero = String.raw`(?<![\d.,])0(?:[,.]0{1,4})?\s*${unit}`;
const positive = String.raw`(?:[1-9]\d{0,7}(?:[,.]\d{1,3}){0,2}|0[.,]0{0,3}[1-9]\d{0,3})`;
const paid = String.raw`(?:\b${positive}\s*${unit}|(?:€|eur\b)\s*${positive})`;
const declaredZero = String.raw`(?:${zero}\s*${fee}|\b${fee}\s*(?::\s*)?${zero})`;
const waived = String.raw`(?:ohne|keine|keinerlei)\s+${fee}`;
// Require a complete statement to avoid "keine Angabe" and conditional waivers.
const buyerWaiver = String.raw`(?:^|[.!;\n])\s*käufer(?:provision|courtage)(?:\s*:\s*|\s+)(?:keine|entfällt)(?=\s*(?:[.!;\n]|$))|\b${fee}\s*:\s*(?:keine|0)(?=\s*(?:[.!;\n]|$))`;
const bullet = '[-–•*✓✔]';
// An offer that ends on Friday is no waiver. A new line starts another statement.
const unconditional = String.raw`(?![^\S\n]*,?[^\S\n]*(?:wenn|falls|sofern|bei|bis)\b)`;
const owner = String.raw`(?:vom|von (?:dem|der|den))\s+(?:bauträger|eigentümer)(?:in|n)?`;
const seller = String.raw`für\s+(?:(?:den|die)\s+)?(?:verk(?:ä|ae)ufer|vermieter)`;

const headline = new RegExp(String.raw`\b(?:${free}|${waived})|${declaredZero}|${buyerWaiver}`, 'i');
// Descriptions often promote other units. Require an actual fee declaration,
// a standalone announcement or a statement about the buyer or this sale.
const disclosure = new RegExp([
  declaredZero,
  buyerWaiver,
  String.raw`(?:^|[.!;:\n])\s*(?:${bullet}\s*)?(?:${free}|${waived})(?=\s*(?:[.!;\n]|$))`,
  // One item of a list, as FindMyHome prints it: "- Provisionsfrei - direkt vom Bauträger -".
  String.raw`(?:^|\s)${bullet}\s*(?:${free}|${waived})\s+${bullet}(?!\s*(?:für|wenn|falls|sofern|bei|bis)\b)`,
  String.raw`(?:^|[.!;:\n]|(?:^|\s)${bullet})\s*(?:${free}|${waived})\s+(?:direkt\s+)?${owner}\b${unconditional}`,
  String.raw`\bwird\s+${free}\s+(?:direkt\s+)?${owner}\s+verkauft\b${unconditional}`,
  String.raw`\b${free}\s+(?:privat)?(?:verkauf|erwerb|(?:an)?kauf)\b${unconditional}`,
  String.raw`\bprivatverkauf\s*[-–,:]?\s*(?:${free}|${waived})(?=\s*(?:[.!;\n]|$))`,
  String.raw`\b(?:${free}|${waived})\s+${buyer}\b${unconditional}`,
  String.raw`\b(?:(?:ver|an)?kauf|erwerb|(?:diese|die) wohnung|(?:dieses|das) objekt)\s+(?:erfolgt|ist)\s+(?:${buyer}\s+)?(?:${free}|${waived})(?!\s+${buyer})${unconditional}`,
  String.raw`\bfällt\s+(?:${buyer}\s+)?${waived}\s+an(?=\s*(?:[.!;\n]|$|,?\s*(?:da|weil)\b))`,
  String.raw`\b${fee}\s+(?:be)?(?:zahlt|trägt|übernimmt)\s+(?:der|die)\s+(?:abgeber|verkäufer|bauträger)(?:in)?(?=\s*(?:[.!;\n]|$))`,
].join('|'), 'i');
const conflict = new RegExp([
  String.raw`\b(?:verk(?:ä|ae)ufer|vermieter)(?:provision|courtage)\s*:?\s*${zero}`,
  String.raw`\b(?:nicht|kein(?:e[mnrs]?)?)\s+(?:(?:mehr|ganz)\s+)?(?:${free}|${waived}|${declaredZero})`,
  String.raw`\b(?:${free}|${fee}|${declaredZero})\s+${seller}`,
  String.raw`\b${seller}\s+(?:fällt\s+)?(?:${free}|${waived}|${declaredZero})`,
  String.raw`\b${free}(?:\s*\?|\s+(?:beratung|besichtigung|anfrage))`,
  // Wohnnet ends nearly every ad with "Provisionspflichtig.", also if its own fee field says "Provisionsfrei für den Käufer!".
  String.raw`\b(?:provisions|courtage)pflichtig(?!\.\s*$)|\b(?:ist|sind)\s+(?:provisions|courtage)pflichtig|(?:zzgl\.?|zuzüglich|plus|\+)\s*${fee}`,
  String.raw`\b${fee}\s+entfällt\s+nicht\b`,
  String.raw`\bbis\s+(?:zum\s+)?baubeginn\b[^.!?\n]{0,60}\b(?:${free}|${waived})`,
  String.raw`\b${fee}(?:\s+${buyer})?\s*(?:(?:beträgt|von|:|i\.h\.v\.)\s*)?${paid}`,
  // In "GESAMT: EUR 228,42 Provision: KEINE" the amount belongs to the label before it.
  String.raw`${paid}\s*${fee}(?!\s*:\s*(?:keine\b(?!\s+angabe)|${free}|0(?:[,.]0{1,4})?(?![\d.,])))`,
].join('|'), 'i');

const waiverWords = /(?:provisions?|courtage)(?:[ -]?frei|\s*:?\s*(?:keine|entfällt|0|(?:be)?(?:zahlt|trägt|übernimmt)))|(?:ohne|keine|keinerlei|%|€|eur)\s*[a-zäöü]{0,12}(?:provision|courtage)/i;

// Project just the decision for MCP searches. Missing and malformed fields
// must match the JS checks below, including when a source sends an array.
export function commissionFreeExpression(): Document {
  function matches(field: string, regex: RegExp, likely = /provision|courtage/i) {
    const input = { $cond: [{ $eq: [{ $type: field }, 'string'] }, field, ''] };
    const check = { $regexMatch: { input, regex } };
    // Every match contains one of these words. Skip the full expressions for long texts without them.
    return field === '$title' ? check : { $cond: [{ $regexMatch: { input, regex: likely } }, check, false] };
  }
  return { $and: [
    { $in: [{ $ifNull: ['$maklerprovision_pct', null] }, [null, 0]] },
    { $or: [
      { $in: ['$is_provisionsfrei', [true, 1]] }, { $eq: ['$maklerprovision_pct', 0] },
      matches('$title', headline), matches('$description', disclosure, waiverWords), matches('$purchase_description', disclosure, waiverWords),
    ] },
    { $not: [matches('$title', conflict)] },
    { $not: [matches('$description', conflict)] }, { $not: [matches('$purchase_description', conflict)] },
  ] };
}

function feeText(row: Document) {
  return {
    title: typeof row.title === 'string' ? row.title : '',
    descriptions: [row.description, row.purchase_description].filter((s): s is string => typeof s === 'string'),
  };
}

export function hasCommissionConflict(row: Document): boolean {
  const { title, descriptions } = feeText(row);
  return (row.maklerprovision_pct != null && row.maklerprovision_pct !== 0) || [title, ...descriptions].some(text => conflict.test(text));
}

export function isCommissionFree(row: Document): boolean {
  if (hasCommissionConflict(row)) return false;
  const { title, descriptions } = feeText(row);
  const pct = row.maklerprovision_pct;
  return pct === 0 || row.is_provisionsfrei === true || row.is_provisionsfrei === 1 ||
    headline.test(title) || descriptions.some(text => disclosure.test(text));
}
