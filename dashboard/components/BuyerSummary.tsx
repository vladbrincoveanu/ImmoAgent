import { moveInStatus, tiedSale } from '@/lib/purchase-tenure';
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
  if (facts.is_auction) warnings.push('Auction valuation only. No asking price for an ordinary sale.');
  if (facts.investor_only) warnings.push('Investor pricing only. Confirm the owner-occupier price before budgeting.');
  if (facts.guide_price) warnings.push('Guide price. Buyers make offers, so the final price can be higher or lower.');
  if (facts.not_a_home === 'Not suited to living') warnings.push('The ad itself says that these rooms are not suited to living there permanently.');
  else if (facts.not_a_home === 'Not approved for living') warnings.push('The ad says that rooms are approved as a studio or workplace, not as a home. Ask whether you may live there.');
  else if (facts.not_a_home === tiedSale) warnings.push('You cannot buy this home alone. Ask for the price of both.');
  else if (facts.not_a_home) warnings.push('Not a finished home. Ask for the permits and the cost of the work.');
  if (facts.restricted_use) warnings.push('Full-time residence is prohibited.');
  if (facts.building_loan_eur_month) warnings.push('A building renovation loan adds ' + eur(facts.building_loan_eur_month) + ' a month. Ask how much is left to repay.');
  if (facts.price_warning === 'project') warnings.push('Possible project price. Check the price for this flat.');
  if (facts.price_warning === 'low') warnings.push('Price per m² is below half the district median asking price. Check with the seller.');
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
    <p className="font-medium">{moveInStatus(facts)}</p>
    <PriceComparison facts={facts} />
    <p>A signed Kaufanbot is usually binding. Include a financing condition and an expiry date.
      Have an Austrian lawyer check it before you sign.{' '}
      <a className="underline" href="https://wien.arbeiterkammer.at/beratung/wohnen/makler/Vorsicht_bei_Miet-_und_Kaufanbot.html">Chamber of Labour checklist</a></p>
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

export function PriceComparison({ facts }: { facts: PurchaseFacts }) {
  const sample = facts.price_sample;
  const pct = facts.price_vs_avg_pct;
  if (!sample) return null;
  return <span data-testid="price-comparison" className="block text-xs text-neutral-600">
    {facts.needs_work && 'Needs renovation, so not compared with the district median · '}
    {!!facts.building_loan_eur_month && 'Building loan not in the price, so not compared with the district median · '}
    {sample.n >= 10 && pct != null && <>{pct === 0 ? 'At' : Math.abs(pct) + '% ' + (pct < 0 ? 'below' : 'above')} district median asking price per m² · </>}
    {sample.n} {sample.n === 1 ? 'home' : 'homes'}{sample.n >= 2 && sample.lower && sample.upper ? ' · middle half of asking prices ' + eur(sample.lower) + '–' + eur(sample.upper) + '/m²' : ''}
  </span>;
}
