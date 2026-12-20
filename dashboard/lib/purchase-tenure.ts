// Exclude explicit disclosures only. Keep the negations fixed-width for
// MongoDB's regex engine, and scope them to the term they precede.
function disclosure(phrases: string[]) {
  const affirmative = String.raw`\b(?<!kein\s|keine\s|keine[mnrs]\s|ohne\s|nicht\s|nicht auf\s|weder\s|no\s|not\s)`;
  return new RegExp(affirmative + '(?:' + phrases.join('|') + String.raw`)\b(?!\s*:\s*(?:nein|no)\b|\s+(?:ist\s+)?möglich\b)`, 'i');
}

// "Vermietet" alone can mean a fixed-term let. "Vermietbar" is an option.
export const indefinitelyRented = disclosure([
  String.raw`unbefristet\s+(?:(?:an|zum mietzins)\s+[^.!?;]{1,60}\s+)?vermietet(?:e[mnrs]?)?`,
  String.raw`unbefristete[mnrs]?\s+(?:haupt)?miet(?:vertrag|verh(?:ä|ae)ltnis|er|e)`,
  String.raw`(?:vermietet|vermietung|(?:haupt)?mietvertrag|mietverhältnis)[\s:(,–-]+(?:ist\s+)?(?:unbefristet|auf unbestimmte zeit)`,
  String.raw`auf unbestimmte zeit vermietet`,
  String.raw`(?:rented|let) indefinitely|indefinitely (?:rented|let)|(?:open-ended|indefinite) tenancy`,
]);

// List actual Baurecht compounds to avoid "baurechtliche Bewilligung".
export const leasedLand = disclosure([
  String.raw`(?<!noch\s)(?:erb)?baurecht(?:s(?:wohnung(?:seigentum)?|eigentum|grund(?:stück)?|liegenschaft|objekt|vertrag|zins(?:en)?|modell|basis))?`,
  String.raw`(?<!noch\s)(?:erb)?pacht(?:grund(?:stück)?|land)|erbpacht(?:recht)?|grund(?:stücks)?pacht|fremdgrund`,
  String.raw`super(?:ä|ae)difikat|(?:gepachtete[mnrs]?|fremde[mnrs]?)\s+grund(?:stück)?`,
  String.raw`grund(?:stück)?\s+(?:ist|wird)\s+(?:gepachtet|nicht mitverkauft|nicht im eigentum)`,
  String.raw`kein eigengrund|ohne grundanteil|leasehold|(?:leased|rented) land|ground lease`,
]);

// Regex queries also match individual entries in the special_features array.
function adFields(pattern: RegExp) {
  return [{ title: pattern }, { description: pattern }, { purchase_description: pattern }, { special_features: pattern }];
}

export function purchaseTenureConditions(params: URLSearchParams) {
  return tenureExclusions({
    include_indefinitely_rented: params.get('include_indefinitely_rented') === 'true',
    include_leasehold: params.get('include_leasehold') === 'true',
  });
}

export function tenureExclusions(options: { include_indefinitely_rented?: boolean; include_leasehold?: boolean }) {
  const exclude = [];
  if (!options.include_indefinitely_rented) {
    exclude.push({ availability_status: 'rented_unbefristet' }, { available_from: indefinitelyRented },
      ...adFields(indefinitelyRented));
  }
  if (!options.include_leasehold) exclude.push(...adFields(leasedLand));
  return exclude.length ? [{ $nor: exclude }] : [];
}

const fixedTerm = disclosure([
  String.raw`befristet\s+vermietet(?:e[mnrs]?)?|befristete[mnrs]?\s+(?:haupt)?miet(?:vertrag|verhältnis)`,
  String.raw`vermietet[\s:(,–-]+(?:befristet|bis\s+\d)|fixed[- ]term tenancy`,
]);
// Only return known date tokens through the public MCP, never arbitrary words from the ad.
const month = /jan(?:uar)?|jän(?:ner)?|feb(?:ruar)?|märz?|mar|apr(?:il)?|mai|juni?|juli?|aug(?:ust)?|sept?(?:ember)?|okt(?:ober)?|nov(?:ember)?|dez(?:ember)?/i;
const date = String.raw`(?:(?:${month.source})\.?\s{1,3}\d{4}|(?:\d{1,2}\.)?\d{1,2}[./]\d{4}|\d{4}(?:-\d{2}(?:-\d{2})?)?)`;
const leaseEnd = disclosure([
  String.raw`(?:befristet\s+)?vermietet\s+(?:befristet\s+)?bis\s+(${date})`,
  String.raw`bis\s+(${date})\s+befristet\s+vermietet(?:e[mnrs]?)?`,
]);
const handover = new RegExp(String.raw`^\s*(?:(?:verfügbar|beziehbar|bezugsfrei)\b\s*)?(?:ab\b\s*)?:?\s*(${date}|sofort)\b`, 'i');
const letFlat = disclosure([String.raw`(?:derzeit|aktuell|noch|ist) vermietet|vermietete[mnrs]? (?:wohnung|immobilie)`]);
const vacant = disclosure([String.raw`bestands?frei|sofort (?:bezugsfertig|beziehbar)|bezugsfrei|vacant possession`]);

// Report only the section with the disclosure. Never send publisher text to an assistant.
export function tenureFacts(ad: Record<string, unknown>) {
  const fields = ['title', 'description', 'purchase_description', 'special_features', 'available_from'];
  function evidence(pattern: RegExp) {
    return fields.find(key => [ad[key]].flat().some(text => typeof text === 'string' && pattern.test(text)));
  }
  const status = ad.availability_status;
  const open = status === 'rented_unbefristet' ? 'availability_status' : evidence(indefinitelyRented);
  const fixed = status === 'rented_befristet' ? 'availability_status' : evidence(fixedTerm) || evidence(leaseEnd);
  const rented = ad.available_from === 'vermietet' ? 'available_from' : evidence(letFlat);
  const available = status === 'vacant' ? 'availability_status' : evidence(vacant);
  const land = evidence(leasedLand);
  const end = !open && fixed ? fields.flatMap(key => [ad[key]].flat())
    .map(text => typeof text === 'string' ? text.match(leaseEnd) : null).find(Boolean) : null;
  return {
    possession: open ? 'open_ended_tenancy' : fixed ? 'fixed_term_tenancy' : rented ? 'tenancy'
      : available ? 'advertised_available' : 'unknown',
    possession_source: open || fixed || rented || available || null,
    advertised_lease_end: end?.[1] ?? end?.[2] ?? null,
    advertised_handover: typeof ad.available_from === 'string' ? ad.available_from.match(handover)?.[1] ?? null : null,
    leasehold_disclosed: land ? true : null, leasehold_source: land ?? null,
  } as const;
}
