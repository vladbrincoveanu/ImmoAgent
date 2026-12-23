import { eur, financingQuery, type Financing } from '@/lib/financing';
import type { PurchaseFacts } from '@/lib/types';

const possession = {
  open_ended_tenancy: 'The ad discloses an open-ended tenancy.',
  fixed_term_tenancy: 'The ad discloses a fixed-term tenancy.',
  tenancy: 'The ad mentions an existing tenancy.',
  unknown: 'Vacant handover is unconfirmed.',
  advertised_available: 'The ad says the flat is available. Verify the handover date.',
};

export function purchaseWarning(facts: PurchaseFacts, price: number | null) {
  const warnings = [];
  if (facts.price_warning === 'project') warnings.push('Possible project price. Check the price for this flat.');
  if (facts.price_warning === 'low') warnings.push('Price per m² is below half the district median. Check with the seller.');
  if (facts.possession?.endsWith('tenancy')) warnings.push(possession[facts.possession]);
  if (facts.leasehold_disclosed) warnings.push('Check the land lease and ground rent.');
  if (price && facts.package_eur === null) warnings.push('Full price unclear. Ask for an itemised total.');
  if (facts.package_eur && facts.package_eur !== price) warnings.push(eur(facts.package_eur) + ' before fees.');
  return warnings.join(' ') || undefined;
}

export function BuyerSummary({ facts, id, price, plan }: {
  facts: PurchaseFacts; id: string; price: number | null; plan?: Financing;
}) {
  const amount = facts.parking_eur ? ' ' + eur(facts.parking_eur) : '';
  const query = new URLSearchParams(financingQuery(plan));
  query.set('listing', id);
  return <section aria-label="Before you make an offer" className="border-y border-[var(--rule)] py-5 space-y-2">
    <h2 className="text-xl font-medium">Before you make an offer</h2>
    <p>{purchaseWarning(facts, price)} {facts.parking_treatment === 'required_extra' && 'Includes' + amount + ' for parking.'}
      {facts.parking_treatment === 'optional' && 'Optional parking' + amount + ' is excluded.'}
      {facts.parking_treatment === 'included' && 'Parking is included.'}</p>
    <p>{!facts.possession?.endsWith('tenancy') && possession[facts.possession ?? 'unknown']}{' '}
      Confirm the full price and vacant handover in writing.</p>
    <a className="inline-flex items-center min-h-11 font-medium underline underline-offset-4" href={'/buyer-check?' + query}>
      Check costs and documents →
    </a>
  </section>;
}
