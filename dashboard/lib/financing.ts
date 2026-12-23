import { DEFAULT_PROFILE, isValidProfile } from './profile';

// Buyer scenarios use the purchase package as the collateral value. Fees are
// an editable, all-in allowance paid in cash, never part of the loan.
export const defaultLtv = 95;
export const defaultFees = 11;
export const defaultRate = 3.8;
export const loanYears = 30;

export function percent(value: string | null): number | undefined {
  if (value == null || !/^\d{1,3}(?:\.\d{1,2})?$/.test(value)) return undefined;
  const n = Number(value);
  return n <= 100 ? n : undefined;
}

export function financingParams(params: Pick<URLSearchParams, 'get'>) {
  const auto = params.get('ltv') === 'auto';
  const cash = Number(params.get('max_equity'));
  return {
    // "auto" uses the bank estimate stored on each home.
    ltv: auto ? undefined : percent(params.get('ltv')) ?? defaultLtv,
    cash: !auto && cash > 0 ? cash : undefined,
    fees: percent(params.get('fees_pct')) ?? defaultFees,
    rate: percent(params.get('rate')) ?? defaultRate,
  };
}

export function monthlyPayment(loan: number, rate: number, years = loanYears) {
  const months = years * 12;
  const r = rate / 1200;
  return r === 0 ? loan / months : loan * r / -Math.expm1(-months * Math.log1p(r));
}

export function financing(price: number, ltv: number, fees = defaultFees, rate = defaultRate) {
  const cents = Math.round(price * 100);
  const down = Math.round(cents * Math.round((100 - ltv) * 100) / 10000);
  const charges = Math.round(cents * Math.round(fees * 100) / 10000);
  const loan = (cents - down) / 100;
  return {
    ltv_pct: ltv, fees_pct: fees, annual_rate_pct: rate, years: loanYears,
    loan_eur: loan, down_payment_eur: down / 100, estimated_fees_eur: charges / 100,
    cash_needed_eur: (down + charges) / 100,
    monthly_payment_eur: Math.round(monthlyPayment(loan, rate) * 100) / 100,
  };
}

export type Financing = ReturnType<typeof financing>;

/** Borrows only what the buyer's cash leaves open. The LTV is the highest loan share, so a home
 * they cannot afford keeps the least cash it needs. */
export function buyerFinancing(price: number, { ltv, cash = 0, fees, rate }: ReturnType<typeof financingParams>, downPct = 20): Financing {
  const plan = financing(price, ltv ?? 100 - downPct, fees, rate);
  if (cash <= plan.cash_needed_eur) return plan;
  const down = Math.min(price, Math.round((cash - plan.estimated_fees_eur) * 100) / 100);
  const loan = Math.round((price - down) * 100) / 100;
  return { ...plan, loan_eur: loan, down_payment_eur: down,
    // Round up, but not because of a floating-point remainder.
    ltv_pct: Math.ceil(Number((loan / price * 10000).toFixed(6))) / 100,
    cash_needed_eur: Math.round((down + plan.estimated_fees_eur) * 100) / 100,
    monthly_payment_eur: Math.round(monthlyPayment(loan, plan.annual_rate_pct) * 100) / 100,
  };
}

// Internal listing links carry only the score and financing choices, never commute details.
export function financingQuery(plan?: Financing, profile?: string | null) {
  const params = new URLSearchParams(plan ? {
    ltv: String(plan.ltv_pct), fees_pct: String(plan.fees_pct), rate: String(plan.annual_rate_pct),
  } : {});
  if (isValidProfile(profile) && profile !== DEFAULT_PROFILE) params.set('profile', profile);
  return params.size ? '?' + params : '';
}

// The sum of the separately rounded down payment and fees is monotone.
// Find the inclusive price cap in cents so Mongo can filter before pagination.
export function priceForCash(budget: number, ltv: number, fees: number) {
  if (ltv === 100 && fees === 0) return undefined;
  let low = 0;
  let high = Math.min(1e12, Math.ceil((budget + 1) * 10000 / (100 - ltv + fees)));
  if (financing(high / 100, ltv, fees).cash_needed_eur <= budget) return undefined;
  while (low + 1 < high) {
    const mid = Math.floor((low + high) / 2);
    if (financing(mid / 100, ltv, fees).cash_needed_eur <= budget) low = mid;
    else high = mid;
  }
  return low / 100;
}

const euros = new Intl.NumberFormat('en-IE', { style: 'currency', currency: 'EUR', maximumFractionDigits: 0 });
export function eur(value: number) { return euros.format(value); }
