// Shared by the dashboard and the offline scorer. Match a unit price in
// either direction. A tax rate, a project range or a parking price is not one.
const owner = String.raw`(?:end(?:verbraucher|nutzer)|eigen(?:nutzer|bedarf|nutzung)|selbstnutzer)(?:innen|in)?(?:kauf)?(?:preis)?`;
const amount = String.raw`(?:€|eur(?:o)?)?\s*(\d{1,3}(?:[. '\u2019]\d{3}){1,2}|\d{5,8})(?:,(\d{1,2})|[.,][–-]+)?(?!\d|[.,]\d)\s*(?:€|eur(?:o)?)?`;
const patterns = [
  new RegExp(String.raw`\b(?:kaufpreis\s*(?:für\s*)?(?:den\s*)?\(?)?${owner}\b\)?(?:\s*[-–:]?\s*(?:kaufpreis|preis|brutto|inkl\.?\s*(?:ust|mwst)\.?|\(whg\)|beträgt|beläuft sich auf|liegt bei|auf|für|ist|von)){0,3}\s*[:=–-]?\s*${amount}`, 'gi'),
  new RegExp(String.raw`(?<![\d.,])${amount}\s*(?:[,(–-]\s*)?(?:für\s+(?:den |die )?|als )?${owner}\b`, 'gi'),
];
// "274.800 – 350.000" is a project range in either order. The dash in "€ 274.800,–" only stands for the cents.
const net = String.raw`(?:netto|(?:zzgl\.?|zuzüglich|exkl\.?|plus|\+)\s*(?:\d+\s*%\s*)?(?:ust|mwst|umsatzsteuer)\.?)`;
const taxNote = String.raw`(?:\s*\(?(${net}|brutto|inkl(?:\.|usive)?\s*(?:\d+\s*%\s*)?(?:ust|mwst|umsatzsteuer)\.?)\)?)?`;
const dash = String.raw`(?:\s*(?:(?<![-–—])[-–—]{1,3}|(?<=[.,]-)–|(?<=[.,]–)-)\s*|[.,][-–—]+(?=€|eur|\d|$))`;
const nextAmount = new RegExp('^' + amount + taxNote + dash + amount, 'i');
const previousAmount = new RegExp(String.raw`(?<![\d.,])${amount}${taxNote}${dash}(?:€|eur(?:o)?)?\s*$`, 'i');
const brokenRange = new RegExp(String.raw`(?<![\d.,])(?=[€e\d])${amount}${taxNote}[^\S\n]*(?<![.,])[-–—][^\S\n]*\n\s*(?=${amount})`, 'gi');
// A label may start its own price: "€ 300.000 Eigennutzerpreis: € 274.800".
const labelAmount = new RegExp(String.raw`^(?:(?!stellplatz|garage|parkplatz)[^,;|]){0,40}?${amount}`, 'i');
const investorBefore = new RegExp(String.raw`(?:\b(?:anleger|investor)(?:innen|en|in)?(?:kauf)?(?:preis)?|\bnetto[- ]?(?:kauf)?preis|preis\s*\(?${net}\)?)(?:\s*\(?(?:${net}|(?:kauf)?preis|beträgt|ist|von)\)?)*\s*[:=–-]?\s*$`, 'i');
const investorAfter = new RegExp(String.raw`^\s*\(?(?:(?:für\s+(?:den |die )?|als )?(?:anleger|investor)[a-z]*|${net})`, 'i');
const withParking = /^\s*\(?(?:inkl\.?|inklusive|mit|samt)\s+(?:[^\s,;]+\s+){0,2}?[^\s,;]*(?:garage|stellplatz|parkplatz)/i;
const euros = digits => Number(digits.replace(/\D/g, ''));
const flatPrice = 60000;
const hasOwnPrice = after => euros(after.match(labelAmount)?.[1] ?? '') >= flatPrice || /^\s*:?\s*auf (?:an|nach)frage/i.test(after);

// True if a dash joins the owner amount to another flat price. A price that names
// its own investor, parking or tax terms is separate. So is a sum too small for a flat.
function inRange(part, found, ownerFirst) {
  const start = found.index + found[0].indexOf(found[1]);
  const price = euros(found[1]);
  if (ownerFirst) {
    const pair = part.slice(start).match(nextAmount);
    if (!pair) return false;
    const other = euros(pair[4]), after = part.slice(start + pair[0].length);
    const label = after.match(investorAfter);
    const investor = label && other < price && !hasOwnPrice(after.slice(label[0].length));
    return other >= flatPrice && !investor && !(other > price && other - price <= 40000 && withParking.test(after));
  }
  const before = part.slice(Math.max(0, start - 200), start);
  const pair = before.match(previousAmount);
  if (!pair) return false;
  const investor = investorBefore.test(before.slice(0, pair.index)) || new RegExp(net, 'i').test(pair[3] ?? '');
  return euros(pair[1]) >= flatPrice && !(investor && !hasOwnPrice(part.slice(found.index + found[0].length)));
}
const investorAd = /\b(?:anleger(?:innen?|wohnung(?:en)?|objekt|hit|kaufpreis|preis)?|vorsorgewohnung(?:en)?|anlagewohnung(?:en)?|(?:wohn)?investment(?:wohnung|objekt|möglichkeit)?|jetzt investieren)\b/i;
const netPrice = /\b(?:netto[- ]?(?:kauf)?preis|(?:kauf)?preis\s+netto|nettokaufpreis)\b|(?:zzgl\.?|zuzüglich|exkl\.?|plus|\+)\s*(?:20\s*%\s*)?(?:u\.?\s*st|mwst|umsatzsteuer|vat)\b/i;
const auction = /\b(?:zwangsversteigerung|versteigerung(?:stermin|sobjekt)?|bieterverfahren|geringstes gebot|wird versteigert|schätzwert\s*[:€]|gerichtlicher schätzwert)/i;
// Buyers make offers above or below the printed amount, as in RE/MAX's "DAVE".
const offers = /(?<!\b(?:kein|ohne)\s+(?:digitales?\s+)?)\bangebotsverfahren\b|\bdave[- ]richtpreis\b|\bpreis\b[^.;!?\n]{0,40}\bum einen (?:richt|start)preis\b/i;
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
const works = String.raw`(?:sanierung|renovierung)`;
const renovation = new RegExp([
  String.raw`${works}s?(?:bedürftig|würdig)|zu (?:sanieren|renovieren)|unsaniert|sanierungsfall|rohbau|belagsfertig|rohdiamant`,
  // Not "keine Sanierung erforderlich" and not "leichter Renovierungsbedarf".
  String.raw`(?<!keine |keinerlei |ohne )\b(?:(?:komplett|general|total|voll|grund|kern)[ -]?)?${works} (?:ist |wäre )?(?:dringend |unbedingt )?(?:erforderlich|notwendig|nötig)`,
  String.raw`(?:erheblich|groß|hoh|rückgestaut)e[mnrs]? (?:${works}s- und )?${works}sbedarf|(?<!leichte[mnrs]? |kleine[mnrs]? |keine[mnrs]? |kein )\b${works}sbedarf aufweist`,
  String.raw`(?<!teilweise |leicht )\b(?:modernisierungs|adaptierungs)bedürftig`,
  String.raw`(?:wohnung|einheit) (?:verfügt über|hat|besitzt) (?:derzeit |aktuell )?keine heizung|(?:kostenvoranschlag|angebot) für den einbau einer heizung`,
  String.raw`erneuerung der [^.!?\n]{0,60}installation(?:en)? (?:ist )?(?:erforderlich|notwendig|nötig)`,
  String.raw`\b(?:wohnung|ausstattung) bedarf einer (?:umfassenden |kompletten |vollständigen )?(?:modernisierung|${works})`,
  String.raw`\bdie wohnung (?:umfassend|komplett|vollständig) zu (?:erneuern|modernisieren)|durch gezielte ${works}smaßnahmen neues leben`,
  String.raw`in die jahre gekommene[mnrs]? (?:[\p{L}-]+ )?(?:altbau|eigentums)?wohnung`,
].join('|'), 'iu');
// In the text, these words can describe the building or another flat.
const forWork = /(?:sanierungs|renovierungs)(?:projekt|objekt)|\b(?:handwerker|bastler)|\bneeds? (?:of )?renovat/i;

// Nobody can live in a raw attic or a shop yet, so its low price per m² is no bargain. A flat can be sold together
// with an attic, and "Dachgeschossausbau" with a room count can be a finished home.
const rawAttic = /\brohdach(?:boden|böden|gescho)/i;
const atticProject = /\b(?:dachboden|dachgescho(?:ss|ß)|dg)[- ]?ausbau|\b(?:bau)?(?:bewilligt|genehmigt)e[mnrs]?\s+(?:dachboden|dachgescho|dg\b)|\baufstockung\b/i;
const premises = /^[^\p{L}]*(?:(?:\p{L}+[ -]){0,2}geschäfts(?:lokal|fläche|räume)|büro(?:fläche|lokal|räume)?|ordination|gewerbe(?:fläche|lokal|objekt)|lager(?:raum|fläche|halle)?|hobbyraum)(?!\p{L})/iu;
const dwelling = /wohn(?!haus)|zimmer|loft(?!stil)|apartment|gar[cç]onni|penthouse|maisonette/i;

// The building permit fixes the use of a room. "Als Büro geeignet" says nothing about it.
const workplace = String.raw`(?:atelier|büro|geschäftslokal|ordination|gewerbe|lager|arbeitsr(?:aum|äume))`;
const unapproved = new RegExp(String.raw`(?<!ehemals |früher |ursprünglich |einst |nicht |(?<!nicht )als wohn\p{L}* (?:oder|und) )\bals ${workplace}(?:(?!(?<!nicht )als wohn)[^.!?\n]){0,40}\bgewidmet|(?<!keine |ehemalige |ehemaligen |frühere |früheren |ohne )\b${workplace}s?widmung\b`, 'iu');

// "Verkauf ausschließlich gemeinsam mit einer der großen Penthousewohnungen": nobody can buy this home for its price.
const together = String.raw`(?:nur|ausschließlich) (?:gemeinsam|zusammen|im paket) mit (?:einer|der|dem|einem) [^.!?\n]{0,40}(?:wohnung|penthouse|haus)`;
const bundled = new RegExp(String.raw`\b(?:verkauf|verkauft|abgabe)\b[^.!?\n]{0,20}\b${together}|\b${together}[^.!?\n]{0,20}\b(?:erhältlich|verkäuflich|verkauft|zu (?:kaufen|erwerben))`, 'i');

// "Das Objekt ist nicht als klassische Wohnung für eine dauerhafte Wohnnutzung zu positionieren", as an ad for a damp basement says.
const unsuited = /(?:(?:objekt|einheit|fläche|räumlichkeiten) (?:ist|sind)|(?:ist|sind) (?:das|die) (?:objekt|einheit|fläche|räumlichkeiten))\b(?:(?!\bnur\b)[^.!?\n]){0,40}\bnicht als (?:klassische |reguläre )?wohnung (?:für [^.!?\n]{0,40})?(?:zu positionieren|geeignet|nutzbar)/i;

// The patterns are slow, and most ads mention only a few of their subjects. Look for plain words in lower case first.
// Every match of a pattern contains one of its words. Update both together.
const lower = text => text.toLowerCase().replaceAll('ſ', 's'); // Patterns with the u flag read "ſ" as "s".
const words = {
  owner: /nutzer|eigenbedarf|eigennutzung|endverbraucher/,
  investorAd: /anleger|vorsorgewohnung|anlagewohnung|investment|investieren/,
  auction: /versteiger|bieterverfahren|geringstes gebot|schätzwert/,
  offers: /angebotsverfahren|richtpreis|startpreis/,
  restrictedUse: /wohnsitz|ganzj|dauerwohn|dauerhaft|residence/,
  renovation: /sanierung|renovierung|zu sanieren|zu renovieren|unsaniert|rohbau|belagsfertig|rohdiamant|in die jahre gekommene|modernisierung|adaptierungs|keine heizung|einbau einer heizung|erneuerung der|zu erneuern|zu modernisieren/,
  bundled: /gemeinsam mit|zusammen mit|im paket mit/,
  unapproved: /gewidmet|widmung/,
  unsuited: /nicht als/,
  // A net price says "netto", or a word for "plus" and a word for the tax.
  plus: /netto|zzgl|zuzüglich|exkl|plus|\+/,
  tax: /netto|u\.?\s*st|mwst|umsatzsteuer|vat/,
};
const forInvestors = low => words.investorAd.test(low) || (words.plus.test(low) && words.tax.test(low));
// Pair every list with its patterns for the test. A list without a pattern fails there.
const paired = (lists, patterns) => Object.entries(lists).flatMap(([name, list]) => [patterns[name]].flat().map(x => [x, list]));

function unready({ title, rooms }, body, low) {
  const text = typeof title === 'string' ? title : '';
  const attic = text.search(rawAttic);
  if (attic >= 0 ? !dwelling.test(text.slice(0, attic)) : !(rooms > 0) && atticProject.test(text))
    return 'Attic to convert';
  if (premises.test(text) && !dwelling.test(text)) return 'Business premises';
  if (words.bundled.test(low) && bundled.test(body)) return 'Sold only with another home';
  if (words.unapproved.test(low) && unapproved.test(body)) return 'Not approved for living';
  return words.unsuited.test(low) && unsuited.test(body) ? 'Not suited to living' : null;
}

// "1,8 % vom Kaufpreis zzgl. 20 % USt.", "EUR 2.500,00 (zzgl. 20% USt)" and "2.000 EUR + Barauslagen + 20 % USt" are fees.
// No flat costs a share of its price or less than 60,000 euros. The end of "254 200" is not a sum of its own.
const plusVat = String.raw`(?:(?:\+|plus|zzgl\.?)\s*(?:barauslagen|cash expenses|disbursements)\s*(?:und\s*)?)?(?:zzgl\.?|zuzüglich|exkl\.?|plus|\+)?\s*(?:20\s*%\s*)?(?:ust|mwst|umsatzsteuer|vat)\b`;
const feeTax = new RegExp([
  String.raw`\d+(?:[.,]\d+)?\s*%\s*(?:netto\s+)?(?:\p{L}*honorar\s*)?(?:(?:des|vom|of the)\s+(?:\p{L}+betrag(?:e?s)?|(?:gesamt-?|brutto-?)?(?:kauf)?preis(?:es)?|purchase price)\s*)?(?:netto\s*)?\(?(?=[ezp+])${plusVat}`,
  String.raw`\b(?:gesamt|brutto)?kaufpreises\s*(?:netto\s*)?(?=[ezp+])${plusVat}`,
  String.raw`(?<![\d.,]|\d[ '’])(?<!\bkaufpreis(?:\s+(?:beträgt|von))?\s*[:=]?\s*(?:€|eur(?:o)?)?\s*)(?:[1-5]?\d[., ]\d{3}|[1-5]?\d{1,4})(?!\d)(?:,\d{2}|,[-–]+)?\s*(?:€|eur(?:o)?)?\s*,?\s*(?:netto\s*)?\(?(?=[ezp+])${plusVat}(?!\.?\)?\s*(?:pro|je|\/)\s*m)`,
  String.raw`\bbruttomonatsmieten?\b[^;|\n]{0,80}?(?=[ezp+])${plusVat}`,
].join('|'), 'giu');

// A marketing audience or VAT on legal fees does not identify a net ask.
function withoutMarketing(text) {
  return text.replace(/\b(?:vertragserrichtung|notar|treuhand)\w*(?:(?!(?<!des |vom )\b(?:netto)?(?:kauf)?preis)[^|;\n]){0,80}?(?:zzgl\.?|zuzüglich|exkl\.?|plus|\+)\s*(?:20\s*%\s*)?(?:ust|mwst|umsatzsteuer)/gi, '')
    .replace(/\b(?:auch für (?:den |die )?anleger|für (?:anleger|eigennutzer)\s*(?:,|und|als auch|oder)\s*(?:für )?(?:anleger|eigennutzer)|(?:singles|paare|familien|senioren|eigennutzer)\s*(?:,|und|oder|sowie)\s*(?:für )?anleger)\b/gi, '')
    .replace(/\bideal für anleger\s*(?:,|und|oder)\s*(?:singles|paare|familien|studenten)\b/gi, '')
    .replace(/\berstvermietung ihrer anlegerwohnung kostenlos\b/gi, '')
    .replace(/\b(?:monatliche|sonstige) kosten\s*\(\s*exkl\.?\s*(?:mwst|ust)\.?\s*\)/gi, '')
    .replace(feeTax, '');
}

// "Als Eigenheim oder Vorsorgewohnung", "33 Eigentums- und Vorsorgewohnungen" and "auch für Anleger" invite owners as well.
// A price for investors, "nur für Anleger" and "diese Vorsorgewohnung" do not.
const resident = /eigen(?:nutz|heim|bedarf|tums)|selbst(?:nutz| ?(?:be)?wohn)|endnutz|zuhause|\bsingles?\b|\bpaaren?\b|pärchen|famil|senior|studier|student|pendler|berufseinsteiger|starterwohnung|bewohner|für alle\b/i;
const exclusive = /\b(?:nur|ausschließlich|rein(?:e[nrs]?)?|purely|nicht|kein(?:e[mnrs]?)?)\b/i;
const investorPrice = /(?:anleger|investor)\S{0,8}preis|preis\S*\s+(?:\S+\s+){0,2}(?:für\s+)?(?:anleger|investor)/i;
const also = String.raw`(?:\b(?:oder|und|auch|ebenso|sowie|alternativ|option)\b|[&/])`;
const investorHome = String.raw`(?:vorsorge|anleger|anlage|investment)(?:wohnung|objekt)`;
const alsoInvestorHome = new RegExp(also + '[^.]{0,60}?' + investorHome, 'i');
const onEnquiry = /\b(?:speziell\w*\s+)?anleger(?:kauf)?preis(?:liste)?\s+auf\s+anfrage\b|\bauf\s+anfrage\b[^.;|\n]{0,60}?(?:\banleger(?:kauf)?preis\w*|\bpreisliste\s+für\s+anleger)|\banlegerpreisliste\b[^.;|\n]{0,30}\banfrage\b/gi;

function withoutInvitations(text, headline) {
  return (headline ? text : text.replace(onEnquiry, '')).split(/\s[*•●▪✓✔]\S?\s/).filter((line, i, lines) => {
    if (exclusive.test(line) || investorPrice.test(line)) return true;
    if (new RegExp(investorHome, 'i').test(line)) return !(alsoInvestorHome.test(line) && (resident.test(line) || /\b(?:auch|ebenso|alternativ|option)\b/i.test(line)));
    // "Ein sicheres Investment" praises any home, unless it is the headline of the ad.
    // A list can name its audiences one by one: "• Familien • Eigennutzer • sowie Anleger".
    const nearby = lines.slice(Math.max(0, i - 2), i + 2).join(' ');
    return !(resident.test(nearby) || /\bauch\b/i.test(line) || !headline && !/anleger|investier/i.test(line));
  }).join(' * ');
}

// "Kaufpreis für Anleger: EUR 254.200 netto" in an ad for EUR 274.800: the advertised price is the one for owners.
const investorLabel = new RegExp(String.raw`(?:\b(?:anleger|investor)(?::?innen|en|in)?(?:kauf)?(?:preis)?|\bnetto[- ]?(?:(?:ver)?kauf|preis|kaufpreis)|preis\s*\(?${net}\)?)` +
  String.raw`(?:\s*(?:\(?${net}\)?|\(netto\)|netto|zzgl\.?\s*20\s*%|(?:kauf)?preis|\)|für diese wohnung|erhältlich und kostet|beträgt|beläuft sich auf|liegt bei|ist|von|um|auf)(?=[\s:]))*\s*[:=–-]?\s*$`, 'i');
const anyAmount = new RegExp(String.raw`(?<![\d.,])(?=[€e\d])${amount}`, 'gi');
const statedForOwners = new RegExp(String.raw`\b(?:angegeben|angeführt|ausgewiesen|genannt)e[mnrs]? (?:verkaufs|kauf)?preis (?:handelt es sich um|ist|versteht sich als) (?:de[nr] |einen? )?(?:brutto-?)?${owner}\b`, 'i');

const taxed = new RegExp(String.raw`^\s*\(?${net}`, 'i');
// "Nur für Anleger" and "der angegebene Kaufpreis versteht sich netto" settle it. So does a range of investor prices.
const investorsOnly = new RegExp(String.raw`\b(?:nur|ausschließlich) (?:für|an) (?:anleger|investor)|\b(?:angegeben|angeführt|ausgewiesen|genannt)e[mnrs]? (?:verkaufs|kauf)?preise?\b[^.;|\n]{0,60}?(?:\bnetto|anlegerpreis|${net})`, 'i');
const upTo = new RegExp(String.raw`^\s*(?:,?[-–]+\s*)?(?:\(?(?:${net}|netto)\)?\s*)*(?:bis|[-–—])\s*(?:€|eur(?:o)?)?\s*\d`, 'i');

function advertisedToOwners({ title, price_total: price }, text) {
  if (!(price >= flatPrice) || /(?:anleger|investor|netto)[- ]?\S*preis|\bnetto\b/i.test(title ?? '')) return null;
  if (statedForOwners.test(text)) return price;
  if (investorsOnly.test(text)) return null;
  const asks = new Set();
  let named = false;
  for (const found of text.matchAll(anyAmount)) {
    const label = euros(found[1]) >= flatPrice && text.slice(Math.max(0, found.index - 100), found.index).match(investorLabel);
    if (!label) continue;
    if (upTo.test(text.slice(found.index + found[0].length))) return null;
    named ||= /anleger|investor/i.test(label[0]);
    asks.add(Number(found[1].replace(/\D/g, '') + '.' + (found[2] || '0')));
  }
  const [ask] = asks;
  // Investors rarely pay the full VAT less. A price that is only called net must match the advertised one with 20 percent VAT.
  const separate = named ? price > ask && price <= ask * 1.25 : Math.abs(price - ask * 1.2) <= 1;
  return asks.size === 1 && separate ? price : null;
}

function ownerTerms(ad) {
  const values = new Set();
  let text = [ad.title, ad.description, ad.purchase_description, ad.special_features, ad.available_from]
    .flat().filter(x => typeof x === 'string').join('\n').replace(/[^\S\n]+/g, ' ');
  // "0,25% vom Finanzierungsbetrag", with "(zzgl. 20% USt)" on the next line.
  if (/\((?:zzgl|zuzüglich|exkl)/i.test(text)) text = text.replace(/(?<!\s)\s+(?=\((?:zzgl|zuzüglich|exkl)\b)/gi, ' ');
  if (/[-–—] ?\n/.test(text)) text = text.replace(brokenRange, start => start.trimEnd() + ' ');
  const low = lower(text);
  const investors = forInvestors(low);
  // A garage in the headline is a feature of the home, unless the headline offers just the garage to investors.
  // In the text, the investor price may be for the garage alone.
  const headline = investors && typeof ad.title === 'string' ? withoutMarketing(ad.title)
    .replace(/(?:stellplatz|garage)\w*\s*(?:für|:)\s*(?:die |den )?(?:anleger|kaufpreis netto)\w*/gi, '') : '';
  let investor = investorAd.test(withoutInvitations(headline, true)) || /\bkaufpreis\s+netto\b/i.test(headline);
  const parts = !investors && !words.owner.test(low) ? []
    : text.split(/[;|·\n!?]|,?\s+(?=(?:(?:zzgl\.?|zuzüglich|plus|\+)\s*)?(?:(?:makler|käufer|vermittlungs)?provision|courtage|maklergebühr)\b)|(?<!zzgl|inkl|exkl|bzw|ca|nr)\.(?=\s+\p{Lu})/iu);
  for (const part of parts) {
    const lowPart = lower(part);
    const forOwners = words.owner.test(lowPart);
    if (!forOwners && !forInvestors(lowPart)) continue;
    if (/\b(?:makler|käufer|vermittlungs)?provision\b|courtage|maklergebühr/i.test(part)) continue;
    const priced = withoutMarketing(part);
    if ((investorAd.test(withoutInvitations(priced)) || netPrice.test(priced)) && (!/\b(?:betriebs|heiz|laufende )kosten|rücklage|\bmiete\b|stellplatz|garage/i.test(priced)
        || /anleger(?:kauf)?preis|netto(?:kauf)?preis|vorsorgewohnung/i.test(priced))) investor = true;
    if (!forOwners) continue;
    for (const pattern of patterns) {
      for (const found of part.matchAll(pattern)) {
        const before = part.slice(0, found.index);
        if (inRange(part, found, pattern === patterns[0])) continue;
        if (taxed.test(part.slice(found.index + found[0].length))) continue;
        if (/(?:garage|stellplatz|parkplatz|\bab\b|\bbis\b)[^.;]{0,40}$/i.test(before)
            || (/anleger(?:kauf)?preis\s*:?\s*$/i.test(before) && !/^\s*(?:kaufpreis|end|eigen|selbst)/i.test(found[0]))
            || /^(?:\s*bis\b|\s*\/m²)/i.test(part.slice(found.index + found[0].length))) continue;
        const price = Number(found[1].replace(/\D/g, '') + '.' + (found[2] || '0'));
        // Less is the price of a parking space.
        if (price >= flatPrice) values.add(price);
      }
    }
  }
  const owner_price = values.size === 1 ? [...values][0] : values.size || !investor ? null : advertisedToOwners(ad, text);
  const is_auction = words.auction.test(low) && auction.test(text);
  const state = [ad.title, ad.condition, ad.building_condition, text].join(' ');
  return { owner_price, investor_only: !owner_price && (investor || values.size > 1),
    is_auction, guide_price: words.offers.test(low) && offers.test(text),
    restricted_use: words.restrictedUse.test(low) && restrictedUse.test(text), not_a_home: unready(ad, text, low),
    needs_work: forWork.test(ad.title ?? '') || (words.renovation.test(lower(state)) && renovation.test(state)) };
}
module.exports = { lower, ownerTerms, paired, restrictedUse, wordLists: paired(words, {
  owner: patterns, investorAd, auction, offers, restrictedUse, renovation, bundled, unapproved, unsuited, plus: netPrice, tax: netPrice,
}) };
