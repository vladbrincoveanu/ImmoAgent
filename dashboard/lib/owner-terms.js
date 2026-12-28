// Shared by the dashboard and the offline scorer. Match a unit price in
// either direction. A tax rate, a project range or a parking price is not one.
const owner = String.raw`(?:end(?:verbraucher|nutzer)|eigen(?:nutzer|bedarf|nutzung)|selbstnutzer)(?:innen|in)?(?:kauf)?(?:preis)?`;
const amount = String.raw`(?:€|eur(?:o)?)?\s*(\d{1,3}(?:[. '\u2019]\d{3}){1,2}|\d{5,8})(?:,(\d{1,2})|[.,][–-]+)?(?!\d|[.,]\d)\s*(?:€|eur(?:o)?)?`;
const patterns = [
  new RegExp(String.raw`\b(?:kaufpreis\s*(?:für\s*)?(?:den\s*)?)?${owner}\b(?:\s*[-–:]?\s*(?:kaufpreis|preis|brutto|inkl\.?\s*(?:ust|mwst)\.?|beträgt|beläuft sich auf|ist|von)){0,3}\s*[:=–-]?\s*${amount}`, 'gi'),
  new RegExp(String.raw`(?<![\d.,])${amount}\s*(?:[,(–-]\s*)?(?:für\s+(?:den |die )?|als )?${owner}\b`, 'gi'),
];
// "274.800 – 350.000" is a project range. The dash in "€ 274.800,–" only stands for the cents.
// A lower second amount is a separate price, such as parking.
const range = new RegExp(String.raw`(?<![\d.,])${amount}(?:\s*(?<![-–—])[-–—]\s*|[.,][-–—]+(?=\d))${amount}`, 'gi');
// "Anlegerpreis: € 254.200 – € 274.800 für Eigennutzer" is a pair, unless the owner label has its own amount.
const investorSide = /anleger(?:innen)?(?:kauf)?(?:preis)?(?:\s+netto)?\s*:?\s*$/i;
const ownerSide = new RegExp(String.raw`^\s*\(?(?:für\s+(?:den |die )?)?${owner}\b(?!(?:(?!stellplatz|garage|parkplatz)[^;|]){0,40}?${amount})`, 'i');
const investorAd = /\b(?:anleger(?:innen?|wohnung(?:en)?|objekt|hit|kaufpreis|preis)?|vorsorgewohnung(?:en)?|anlagewohnung(?:en)?|(?:wohn)?investment(?:wohnung|objekt|möglichkeit)?|jetzt investieren)\b/i;
const netPrice = /\b(?:netto[- ]?(?:kauf)?preis|(?:kauf)?preis\s+netto|nettokaufpreis)\b|(?:zzgl\.?|zuzüglich|exkl\.?|plus|\+)\s*(?:20\s*%\s*)?(?:u\.?\s*st|mwst|umsatzsteuer|vat)\b/i;
const auction = /\b(?:zwangsversteigerung|versteigerung(?:stermin|sobjekt)?|bieterverfahren|geringstes gebot|wird versteigert|schätzwert\s*[:€]|gerichtlicher schätzwert)/i;
// Stop at the end of a sentence, or a ban on pets could read as a ban on living there.
const residence = String.raw`(?:(?:haupt|dauer)wohnsitz(?:e?s|meldung|nahme)?|wohnsitz(?:meldung|nahme)|ganzjährige[mnrs]?\s+(?:be)?(?:wohnen|wohnung|nutzung|wohnnutzung)|ganzjahreswohnen|dauer(?:haftes?n?\s+)?wohnen|(?:main|permanent|full-time) residence)`;
const banned = String.raw`(?:(?:nicht|not)\s+(?:gestattet|erlaubt|zulässig|möglich|genehmigt|begründet|angemeldet|allowed|permitted|possible)|ausgeschlossen|untersagt|unzulässig|verboten|prohibited)`;
const restrictedUse = new RegExp([
  String.raw`\b${residence}\b\s*:\s*(?:nein|no)\b`,
  String.raw`\b${residence}\b(?:(?!haustier|tier|hund|rauch|vermiet|airbnb|erforderlich|pflicht|(?:zweit|ferien|neben)wohn|\bmöglich|\berlaubt|\bgestattet|\bzulässig)[^.;!?\n]){0,45}\b${banned}`,
  String.raw`\b(?:kein(?:e[mnrs]?)?|ohne|nicht\s+(?:als|für|zum)|no|not\s+permitted\s+as\s+a)\s+${residence}\b(?!\s+(?:erforderlich|notwendig|nötig|vorgeschrieben|genutzt(?!\s+werden)))`,
  String.raw`\bnicht\s+(?:erlaubt|gestattet|möglich),?\s+(?:hier\s+)?(?:den|einen)\s+${residence}\b`,
  String.raw`\bnicht\s+ganzjährig\s+(?:bewohnbar|nutzbar)`,
  String.raw`\b(?<!nicht\s)(?:nur|ausschließlich)\s+(?:als\s+)?(?:ferien|zweit|neben|freizeit)wohnsitz`,
].join('|'), 'i');
const renovation = /(?:sanierung|renovierung)s?bedürftig|zu (?:sanieren|renovieren)|unsaniert|sanierungsfall|rohbau|belagsfertig/i;

// A marketing audience or VAT on legal fees does not identify a net ask.
function withoutMarketing(text) {
  return text.replace(/\b(?:vertragserrichtung|notar|treuhand)\w*(?:(?!(?<!des |vom )\b(?:netto)?(?:kauf)?preis)[^|;\n]){0,80}?(?:zzgl\.?|zuzüglich|exkl\.?|plus|\+)\s*(?:20\s*%\s*)?(?:ust|mwst|umsatzsteuer)/gi, '')
    .replace(/\b(?:auch für (?:den |die )?anleger|für (?:anleger|eigennutzer)\s*(?:,|und|als auch|oder)\s*(?:für )?(?:anleger|eigennutzer)|(?:singles|paare|familien|senioren|eigennutzer)\s*(?:,|und|oder|sowie)\s*(?:für )?anleger)\b/gi, '')
    .replace(/\bideal für anleger\s*(?:,|und|oder)\s*(?:singles|paare|familien|studenten)\b/gi, '')
    .replace(/\berstvermietung ihrer anlegerwohnung kostenlos\b/gi, '')
    .replace(/\b(?:monatliche|sonstige) kosten\s*\(\s*exkl\.?\s*(?:mwst|ust)\.?\s*\)/gi, '')
    .replace(/\d+(?:[.,]\d+)?\s*%\s*(?:netto\s+)?(?:des (?:kauf)?preises\s*)?(?:netto\s*)?(?:\+\s*barauslagen\s*)?(?:zzgl\.?|zuzüglich|plus|\+)\s*(?:20\s*%\s*)?(?:ust|mwst|umsatzsteuer)/gi, '');
}

function ownerTerms(ad) {
  const values = new Set();
  // A garage in the headline is a feature of the home, unless the headline offers just the garage to investors.
  // In the text, the investor price may be for the garage alone.
  const headline = typeof ad.title === 'string' ? withoutMarketing(ad.title)
    .replace(/(?:stellplatz|garage)\w*\s*(?:für|:)\s*(?:die |den )?(?:anleger|kaufpreis netto)\w*/gi, '') : '';
  let investor = investorAd.test(headline) || /\bkaufpreis\s+netto\b/i.test(headline);
  const text = [ad.title, ad.description, ad.purchase_description, ad.special_features, ad.available_from]
    .flat().filter(x => typeof x === 'string').join('\n').replace(/[^\S\n]+/g, ' ');
  for (const part of text.split(/[;|·\n!?]|,?\s+(?=(?:(?:zzgl\.?|zuzüglich|plus|\+)\s*)?(?:(?:makler|käufer|vermittlungs)?provision|courtage|maklergebühr)\b)|(?<!zzgl|inkl|exkl|bzw|ca|nr)\.(?=\s+\p{Lu})/iu)) {
    if (/\b(?:makler|käufer|vermittlungs)?provision\b|courtage|maklergebühr/i.test(part)) continue;
    const priced = withoutMarketing(part);
    if ((investorAd.test(priced) || netPrice.test(priced)) && (!/\b(?:betriebs|heiz|laufende )kosten|rücklage|\bmiete\b|stellplatz|garage/i.test(priced)
        || /anleger(?:kauf)?preis|netto(?:kauf)?preis|vorsorgewohnung/i.test(priced))) investor = true;
    if (!/nutzer|eigenbedarf|eigennutzung|endverbraucher/i.test(part)) continue;
    const ranges = [...part.matchAll(range)].filter(({ 0: said, 1: low, 3: high, index }) =>
      Number(low.replace(/\D/g, '')) < Number(high.replace(/\D/g, ''))
        && !(investorSide.test(part.slice(0, index)) && ownerSide.test(part.slice(index + said.length))));
    for (const pattern of patterns) {
      for (const found of part.matchAll(pattern)) {
        const before = part.slice(0, found.index);
        if (ranges.some(r => r.index < found.index + found[0].length && found.index < r.index + r[0].length)) continue;
        if (/(?:garage|stellplatz|parkplatz|\bab\b|\bbis\b)[^.;]{0,40}$/i.test(before)
            || (/anleger(?:kauf)?preis\s*:?\s*$/i.test(before) && !/^\s*(?:kaufpreis|end|eigen|selbst)/i.test(found[0]))
            || /^(?:\s*bis\b|\s*\/m²)/i.test(part.slice(found.index + found[0].length))) continue;
        const price = Number(found[1].replace(/\D/g, '') + '.' + (found[2] || '0'));
        if (price >= 10000) values.add(price);
      }
    }
  }
  const owner_price = values.size === 1 ? [...values][0] : null;
  const is_auction = auction.test(text);
  return { owner_price, investor_only: !owner_price && (investor || values.size > 1),
    is_auction, restricted_use: restrictedUse.test(text),
    needs_work: renovation.test([ad.title, ad.condition, ad.building_condition, text].join(' ')) };
}
module.exports = { ownerTerms, restrictedUse };
