import { eur, type Financing } from '@/lib/financing';

export function FinancingEstimate({ plan }: { plan: Financing }) {
  const values = [
    ['Loan', plan.loan_eur], ['Down payment', plan.down_payment_eur],
    [`Fees & charges (${plan.fees_pct}%)`, plan.estimated_fees_eur], ['Cash needed', plan.cash_needed_eur],
  ] as const;
  return (
    <section className="rounded-lg border border-neutral-200 p-4" data-testid="financing-estimate">
      <div className="flex items-baseline justify-between gap-2 flex-wrap">
        <h3 className="font-medium">Your estimate · {plan.ltv_pct}% LTV</h3>
        <strong className="font-medium text-lg">{eur(plan.monthly_payment_eur)}/mo</strong>
      </div>
      <dl className="grid grid-cols-2 sm:grid-cols-4 gap-3 my-3 text-sm">
        {values.map(([label, amount]) => (
          <div key={label}>
            <dt className="text-neutral-600 text-xs">{label}</dt>
            <dd className="font-medium tabular-nums">{eur(amount)}</dd>
          </div>
        ))}
      </dl>
      <p className="text-xs text-neutral-600">
        Assumes {plan.annual_rate_pct}% interest for {plan.years} years and a valuation equal to the purchase package before fees.
        {' '}Fees are paid upfront. Actual costs and lending terms vary.
      </p>
    </section>
  );
}
