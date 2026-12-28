import type { Document } from 'mongodb';
import { existingTenant, fixedTerm, indefinitelyRented, leasedLand, restrictedUse, tenureFacts } from './tenure-patterns';
export { indefinitelyRented, leasedLand, tenureFacts };

const adText = ['title', 'description', 'purchase_description', 'special_features'];
// Regex queries also match individual entries in the special_features array.
function adFields(pattern: RegExp) {
  return adText.map(field => ({ [field]: pattern }));
}

// Every match of these patterns contains one of its words, in lower case and without umlauts. Mongo finds a word
// far faster than it runs the pattern, so only ads with a word need the pattern. Update both together.
// Keep these conditions out of an indexed first $match. There Mongo reorders them and runs the patterns first.
export const tenureWords: [RegExp, string[]][] = [
  [restrictedUse, ['wohnsitz', 'ganzj', 'dauerwohn', 'dauerhaft', 'residence']],
  [indefinitelyRented, ['befristet', 'unbestimmte', 'indefinite', 'open-ended']],
  [fixedTerm, ['befristet', 'fixed']],
  [existingTenant, ['miete', 'mietvertr', 'mietverh', 'mietzins', 'bestandsverh', 'tenan', 'rented', 'currently let', 'let until']],
  [leasedLand, ['baurecht', 'pacht', 'difikat', 'fremd', 'nicht mitverkauft', 'nicht im eigentum', 'eigengrund', 'grundanteil',
    'lease', 'rented land']],
];

const tenancies = [indefinitelyRented, fixedTerm, existingTenant];
const text = (value: string) => ({ $cond: [{ $eq: [{ $type: value }, 'string'] }, value, ''] });
const adWords = { $toLower: { $concat: [...adText, 'available_from'].flatMap(field => [{ $cond: [{ $isArray: '$' + field },
  { $reduce: { input: '$' + field, initialValue: '', in: { $concat: ['$$value', '\n', text('$$this')] } } }, text('$' + field)] }, '\n']) } };
const mentions = (words: string[]) => ({ $expr: { $let: { vars: { words: adWords },
  in: { $or: [...new Set(words)].map(word => ({ $gte: [{ $indexOfBytes: ['$$words', word] }, 0] })) } } } });

function disclosed(patterns: RegExp[]) {
  const rules = tenureWords.filter(([pattern]) => patterns.includes(pattern));
  return { $and: [mentions(rules.flatMap(([, words]) => words)), { $or: rules.map(([pattern, words]) => ({ $and: [mentions(words),
    { $or: [...(tenancies.includes(pattern) ? [{ available_from: pattern }] : []), ...adFields(pattern)] }] })) }] };
}

export function purchaseTenureConditions(params: URLSearchParams) {
  return tenureExclusions({
    include_indefinitely_rented: params.get('include_indefinitely_rented') === 'true',
    include_leasehold: params.get('include_leasehold') === 'true',
  });
}

export function tenureExclusions(options: { include_indefinitely_rented?: boolean; include_leasehold?: boolean }) {
  const exclude: object[] = [];
  const patterns = [restrictedUse];
  if (!options.include_indefinitely_rented) {
    exclude.push({ availability_status: { $in: ['rented_unbefristet', 'rented_befristet', 'rented'] } });
    patterns.push(...tenancies);
  }
  if (!options.include_leasehold) {
    exclude.push({ leasehold: true }, { ownership: 'leasehold' });
    patterns.push(leasedLand);
  }
  exclude.push(disclosed(patterns));
  return [{ $nor: exclude }];
}

const evidence = ['unknown', 'advertised_available', 'tenancy', 'fixed_term_tenancy', 'open_ended_tenancy'];

export const tiedSale = 'Sold only with another home';

export function mergeTenure(row: Document, copy: Document) {
  row.completion ??= copy.completion;
  row.advertised_handover ??= copy.advertised_handover;
  // The strongest disclosure wins, whichever copy is newer. Silence never clears a tenancy.
  if (evidence.indexOf(copy.possession) > evidence.indexOf(row.possession)) {
    for (const key of ['possession', 'possession_source', 'vacancy_disclosed', 'advertised_lease_end']) row[key] = copy[key];
  } else if (copy.possession === row.possession) {
    row.advertised_lease_end ??= copy.advertised_lease_end;
    row.vacancy_disclosed ??= copy.vacancy_disclosed;
  }
  if (copy.leasehold_disclosed && !row.leasehold_disclosed) {
    row.leasehold_disclosed = true;
    row.leasehold_source = copy.leasehold_source;
  }
  if (copy.restricted_use) row.restricted_use = true;
  if (copy.guide_price) row.guide_price = true;
  row.not_a_home ??= copy.not_a_home;
  if (copy.not_a_home === tiedSale) Object.assign(row, { not_a_home: tiedSale, parking_treatment: 'unclear', package_eur: null });
}

// A tenancy and leased land can apply to the same home. Name both.
export function moveInStatus(facts: Partial<ReturnType<typeof tenureFacts>>) {
  return [facts.not_a_home, facts.restricted_use && 'No full-time residence', facts.leasehold_disclosed && 'Leased land', possessionStatus(facts)]
    .filter(Boolean).join(' · ');
}

function possessionStatus(facts: Partial<ReturnType<typeof tenureFacts>>) {
  if (facts.possession === 'open_ended_tenancy') return 'Let without an end date';
  if (facts.advertised_lease_end) return 'Let until ' + facts.advertised_lease_end;
  if (facts.possession?.endsWith('tenancy')) return 'Let · end date not stated';
  if (facts.completion) return 'Planned handover · ' + facts.completion;
  if (facts.advertised_handover && facts.advertised_handover !== 'sofort') return 'Available from ' + facts.advertised_handover;
  if (facts.vacancy_disclosed) return 'Advertised vacant';
  if (facts.possession === 'advertised_available') return 'Advertised as available now';
  return 'Move-in status not stated';
}
