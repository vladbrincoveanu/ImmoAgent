import { z } from 'zod';
import { financing } from './financing';

export const reviewPrice = 99;
export const documentRequest = 'Bitte bestätigen Sie den gesamten Kaufpreis für Eigennutzer einschließlich aller verpflichtenden Extras und den Termin der bestandsfreien Übergabe schriftlich. Bitte senden Sie die aktuelle Vorschreibung für Wohnung und Stellplatz, die letzte Jahresabrechnung, die Vorausschau und die Beschlüsse zu Sanierungen. Welche Kosten für Heizung, Rücklage und Darlehen sind enthalten? Welche Sonderzahlungen entfallen auf die Wohnung und wann sind sie fällig? Bitte schicken Sie auch einen aktuellen Grundbuchsauszug, den Energieausweis, die Baubewilligungen samt bewilligten Plänen und bei einem Baujahr vor 1919 das Bauwerksbuch, sofern vorhanden.';

const euros = z.number().int().positive().max(100_000_000);
const reference = z.string().trim().min(1).max(160);
const percent = z.number().min(0).max(100).multipleOf(0.01);
const normalize = (s: string) => s.normalize('NFKC').toLowerCase().replace(/\s+/g, ' ');
export const screenInput = z.strictObject({
  advert: z.strictObject({
    source: z.string().trim().min(1).max(400), evidence_location: reference, observed_on: z.iso.date(),
    headline_eur: euros, stated_package_eur: euros.nullish(),
    extras: z.array(z.strictObject({
      label: reference, price_eur: euros.nullish(),
      treatment: z.enum(['required_extra', 'optional', 'included', 'unclear']),
    })).max(12).default([]),
    possession: z.enum(['open_ended_tenancy', 'fixed_term_tenancy', 'tenancy', 'advertised_available', 'unknown']).default('unknown'),
  }),
  property_cap_eur: euros,
  financing: z.strictObject({ ltv_pct: percent, fees_pct: percent.optional(), annual_rate_pct: percent.optional() }).optional(),
});

export function screenPurchase({ advert, property_cap_eur, financing: plan }: z.infer<typeof screenInput>, costs: Parameters<typeof financing>[4] = {}) {
  const follow_up: string[] = [];
  const labels = advert.extras.map(x => normalize(x.label));
  if (new Set(labels).size !== labels.length) follow_up.push('Resolve repeated charges before adding them.');
  let total = advert.headline_eur;
  for (const extra of advert.extras) {
    if (extra.treatment === 'required_extra' && extra.price_eur) total += extra.price_eur;
    else if (extra.treatment === 'required_extra' || extra.treatment === 'unclear') {
      follow_up.push('Confirm whether ' + extra.label + ' costs extra and how much.');
    }
  }
  if (advert.stated_package_eur != null && total !== advert.stated_package_eur) {
    follow_up.push('The stated package differs from the itemised sum. Ask for the full breakdown.');
  }
  const resolved = !follow_up.length;
  const occupied = advert.possession.endsWith('tenancy');
  follow_up.push(occupied ? 'A tenancy is disclosed. Do not assume immediate move-in.'
    : 'Confirm the date and terms of vacant handover in writing.');
  return {
    evidence: advert, property_cap_eur, package_eur: resolved ? total : null,
    budget_status: !resolved ? 'unresolved' : total > property_cap_eur ? 'over_cap' : 'within_advertised_budget',
    over_cap_by_eur: resolved ? Math.max(0, total - property_cap_eur) : null,
    possession_status: occupied ? 'occupied' : advert.possession === 'unknown' ? 'unconfirmed' : 'advertised_available',
    financing: resolved && plan ? financing(total, plan.ltv_pct, plan.fees_pct, plan.annual_rate_pct, costs) : null,
    follow_up, charge_eur: 0,
    basis: 'Transcribed advertising before closing costs. Loan estimates assume the full package as collateral. Verify terms and evidence independently.',
  };
}

export const chargeLabels = {
  full_unit_total_gross: 'Full gross monthly bill',
  operating_costs_only: 'Operating costs only',
  reserve_contribution: 'Monthly reserve contribution',
  building_reserve_balance: 'Building reserve balance',
  special_assessment: 'One-off special payment',
  unknown: 'Other or unclear',
};
const charge = z.strictObject({
  unit_reference: reference.describe('Use an anonymous code for the flat.'),
  month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/),
  basis: z.enum(Object.keys(chargeLabels) as [keyof typeof chargeLabels, ...(keyof typeof chargeLabels)[]]),
  amount_cents: z.number().int().min(0).max(1e12),
  source_and_page: reference.regex(/\d/).describe('Document label and page number, e.g. Exposé p. 2'),
});
export const comparisonInput = z.strictObject({
  first: charge, second: charge,
  same_inclusions: z.boolean().describe('True only after checking both cover the same items, including parking, heating, loans and reserve.'),
});

export function compareCharges({ first, second, same_inclusions }: z.infer<typeof comparisonInput>) {
  const issues = [];
  if (first.unit_reference !== second.unit_reference) issues.push('The unit references differ.');
  if (first.month !== second.month) issues.push('The accounting months differ.');
  if (normalize(first.source_and_page) === normalize(second.source_and_page)) issues.push('Use two distinct page references.');
  if (first.basis !== 'full_unit_total_gross' || second.basis !== 'full_unit_total_gross' || !same_inclusions) {
    issues.push('Check that both figures are full gross monthly totals covering the same items.');
  }
  const delta = issues.length ? null : second.amount_cents - first.amount_cents;
  return { first, second, issues, second_minus_first_cents: delta, charge_eur: 0,
    result: delta === null ? 'needs_clarification' : delta === 0 ? 'same' : 'different',
    basis: 'Buyer-transcribed amounts in euro cents. Source documents and inclusions require independent verification.' };
}
