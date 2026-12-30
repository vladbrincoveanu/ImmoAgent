import { defaultRate, eur, type Financing } from '@/lib/financing';

export function FinancingEstimate({ plan }: { plan: Financing }) {
  const values = [
    ['Loan', plan.loan_eur], ['Down payment', plan.down_payment_eur],
    [plan.fees_pct == null ? 'Fees & charges' : `Fees & charges (${plan.fees_pct}%)`, plan.estimated_fees_eur],
    ['Cash needed', plan.cash_needed_eur],
    ['Loan payment', plan.monthly_payment_eur],
    [plan.complete_bill ? 'Monthly bill incl. reserve' : (plan.estimated_running ? 'Est. running costs' : 'Running costs'), plan.operating_eur],
    ...(!plan.complete_bill ? [[plan.estimated_reserve ? 'Est. reserve' : 'Reserve', plan.reserve_eur] as const] : []),
    ...(plan.building_loan_eur ? [['Building loan', plan.building_loan_eur] as const] : []),
  ] as const;
  return <section className="rounded-lg border border-neutral-200 p-4" data-testid="financing-estimate">
    <div className="flex items-baseline justify-between gap-2 flex-wrap">
      <h3 className="font-medium">Your estimate · {Number(plan.ltv_pct.toFixed(2))}% LTV</h3>
      <strong className="font-medium text-lg">{eur(plan.monthly_total_eur)}/mo</strong>
    </div>
    <dl className="grid grid-cols-2 sm:grid-cols-4 gap-3 my-3 text-sm">
      {values.map(([label, amount]) => <div key={label}>
        <dt className="text-neutral-600 text-xs">{label}</dt>
        <dd className="font-medium tabular-nums">{eur(amount)}</dd>
      </div>)}
    </dl>
    <p className="text-xs text-neutral-600">
      {plan.annual_rate_pct}% interest {plan.annual_rate_pct === defaultRate && '(October 2026 assumption) '}over {plan.years} years.
      {plan.fees_pct == null && <> Upfront fees include 6.6% of the purchase price, {plan.commission_free
        ? 'no agent fee' : 'an assumed 3.6% agent fee'}, 1.44% of the loan and €85.</>}
      {plan.estimated_running && ' Running costs are estimated at €2.50/m².'}
      {plan.estimated_reserve && ' Reserve estimated at €1.20/m².'} Confirm the monthly bill and lending terms.
    </p>
  </section>;
}
