import { ownerTerms } from './owner-terms';
import { disclosure, indefinitelyRented, leasedLand } from './tenure-patterns';
export { indefinitelyRented, leasedLand };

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
    exclude.push({ availability_status: { $in: ['rented_unbefristet', 'rented_befristet', 'rented'] } },
      { available_from: indefinitelyRented }, { available_from: existingTenant }, ...adFields(existingTenant),
      ...adFields(indefinitelyRented));
  }
  if (!options.include_leasehold) exclude.push({ leasehold: true }, { ownership: 'leasehold' }, ...adFields(leasedLand));
  return exclude.length ? [{ $nor: exclude }] : [];
}

export const existingTenant = disclosure([
  String.raw`(?<!nicht unbefristet\s|nicht befristet\s)vermietet(?:e[mnrs]?)?(?!\s+(?:werden|wird|werden kann|oder verkauft))|aufrechte[mnrs]?\s+miet(?:vertrag|verhältnis)|sitzende[mnrs]?\s+mieter`,
  String.raw`(?:haupt)?mietzins\s*[:€]|miete netto\s*:\s*\d|(?:bestehende[mnrs]?|laufende[mnrs]?)\s+mietvertrag`,
]);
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
  const rented = status === 'rented' ? 'availability_status' : evidence(letFlat) || evidence(existingTenant);
  const available = status === 'vacant' ? 'availability_status'
    : /^(?:ab )?sofort\b/i.test(String(ad.available_from)) ? 'available_from' : evidence(vacant);
  const land = ad.leasehold === true || ad.ownership === 'leasehold' ? 'ownership' : evidence(leasedLand);
  const end = !open && fixed ? fields.flatMap(key => [ad[key]].flat())
    .map(text => typeof text === 'string' ? text.match(leaseEnd) : null).find(Boolean) : null;
  const full = fields.flatMap(key => [ad[key]].flat()).filter(t => typeof t === 'string').join('\n');
  const dated = new RegExp(String.raw`(?:bis(?: zum)?\s+)(${date})\s+(?:befristet\s+)?vermietet`, 'i').exec(full);
  const completion = /(?:fertigstellung|übergabe|beziehbar|bezugsfertig|verfügbar|bezugsbereit)(?:\s+ab)?[\s:,-]*(?:(?:ca\.?|geplant|voraussichtlich|im|für|mit|ab|ist)\s*){0,4}((?:Q[1-4]|[1-4]\.\s*Quartal|Herbst|Frühling|Sommer|Winter|Ende|Anfang)?[\s/.-]*20\d\d)\b/i;
  const complete = (full.match(completion)?.[1] ?? ('Verfügbar ' + ad.available_from).match(completion)?.[1])
    ?.trim().replace(/\//g, ' ');
  const lease = end?.[1] ?? end?.[2] ?? dated?.[1] ?? null;
  const terms = ownerTerms(ad);
  return {
    ...terms,
    completion: complete || null,
    possession: open ? 'open_ended_tenancy' : fixed || dated ? 'fixed_term_tenancy' : rented ? 'tenancy'
      : available ? 'advertised_available' : 'unknown',
    possession_source: open || fixed || rented || available || null,
    advertised_lease_end: open ? null : lease,
    advertised_handover: complete || (typeof ad.available_from === 'string' ? ad.available_from.match(handover)?.[1] ?? null : null),
    leasehold_disclosed: land ? true : null, leasehold_source: land ?? null,
  } as const;
}

export function moveInStatus(facts: Partial<ReturnType<typeof tenureFacts>>) {
  if (facts.restricted_use) return 'No full-time residence';
  if (facts.leasehold_disclosed) return 'Leased land';
  if (facts.possession === 'open_ended_tenancy') return 'Let without an end date';
  if (facts.advertised_lease_end) return 'Let until ' + facts.advertised_lease_end;
  if (facts.possession?.endsWith('tenancy')) return 'Let · end date not stated';
  if (facts.completion) return 'Planned handover · ' + facts.completion;
  if (facts.possession === 'advertised_available') return 'Advertised vacant';
  if (facts.advertised_handover) return 'Available from ' + facts.advertised_handover;
  return 'Move-in status not stated';
}
