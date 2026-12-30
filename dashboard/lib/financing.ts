import { DEFAULT_PROFILE, isValidProfile } from './profile';

// Buyer scenarios use the purchase package as the collateral value. Fees are
// an editable, all-in allowance paid in cash, never part of the loan.
export const defaultLtv = 90;
export const defaultRate = 4.3;
export const loanYears = 30;

export function percent(value: string | null): number | undefined {
  if (value == null || !/^\d{1,3}(?:\.\d{1,2})?$/.test(value)) return undefined;
  const n = Number(value);
  return n <= 100 ? n : undefined;
}

// A share derived from an exact cash amount needs enough precision to
// reproduce the same cents on an independently opened listing.
function loanShare(value: string | null) {
  return value && /^\d{1,3}\.\d{1,9}$/.test(value) && Number(value) <= 100 ? Number(value) : percent(value);
}

export function financingParams(params: Pick<URLSearchParams, 'get'>) {
  const auto = params.get('ltv') === 'auto';
  const cash = Number(params.get('max_equity'));
  return {
    // "auto" uses the bank estimate stored on each home.
    ltv: auto ? undefined : loanShare(params.get('ltv')) ?? defaultLtv,
    cash: !auto && cash > 0 ? cash : undefined,
    fees: percent(params.get('fees_pct')),
    rate: percent(params.get('rate')) ?? defaultRate,
  };
}

export function monthlyPayment(loan: number, rate: number, years = loanYears) {
  const months = years * 12;
  const r = rate / 1200;
  return r === 0 ? loan / months : loan * r / -Math.expm1(-months * Math.log1p(r));
}

type Costs = {
  commission_free?: boolean | null; area_m2?: number | null; betriebskosten?: number | null;
  betriebskosten_estimated?: boolean; ruecklage_eur_month?: number | null; monthly_charges_eur?: number | null;
  building_loan_eur_month?: number | null;
};
const rounded = (value: number) => Math.round(value * 100) / 100;

// The scrapers' own estimate already includes a reserve and heating, so it cannot stand in for running costs.
export function runningCosts({ area_m2, betriebskosten, betriebskosten_estimated }: Costs) {
  return (betriebskosten_estimated ? null : betriebskosten) ?? rounded((area_m2 ?? 0) * 2.5);
}

export function financing(price: number, ltv: number, fees?: number, rate = defaultRate, costs: Costs = {}) {
  const down = rounded(price * (100 - ltv) / 100);
  return schedule(price, down, ltv, fees, rate, costs);
}

function schedule(price: number, down: number, ltv: number, fees: number | undefined, rate: number, costs: Costs) {
  const loan = rounded(price - down);
  const charges = rounded(fees == null ? price * (costs.commission_free ? .066 : .102) + loan * .0144 + 85 : price * fees / 100);
  const payment = rounded(monthlyPayment(loan, rate));
  const size = costs.area_m2 ?? 0;
  // A published complete monthly bill already includes its reserve.
  const bill = costs.monthly_charges_eur;
  const running = bill ?? runningCosts(costs);
  const reserve = bill != null ? 0 : costs.ruecklage_eur_month ?? rounded(size * 1.2);
  const buildingLoan = costs.building_loan_eur_month ?? 0;
  return {
    ltv_pct: ltv, fees_pct: fees, annual_rate_pct: rate, years: loanYears,
    loan_eur: loan, down_payment_eur: down, estimated_fees_eur: charges,
    cash_needed_eur: rounded(down + charges), monthly_payment_eur: payment,
    monthly_total_eur: rounded(payment + running + reserve + buildingLoan), operating_eur: running, reserve_eur: reserve,
    building_loan_eur: buildingLoan,
    complete_bill: bill != null, commission_free: !!costs.commission_free,
    estimated_running: bill == null && (costs.betriebskosten == null || !!costs.betriebskosten_estimated),
    estimated_reserve: bill == null && costs.ruecklage_eur_month == null,
  };
}

export type Financing = ReturnType<typeof financing>;

export function buyerFinancing(price: number, { ltv, cash = 0, fees, rate }: ReturnType<typeof financingParams>,
  downPct = 20, costs: Costs = {}): Financing {
  const plan = financing(price, ltv ?? 100 - downPct, fees, rate, costs);
  if (cash <= plan.cash_needed_eur) return plan;
  // Every additional euro down also reduces loan-related fees by 1.44 cents.
  const extra = (cash - plan.cash_needed_eur) / (fees == null ? .9856 : 1);
  const down = Math.min(price, rounded(plan.down_payment_eur + extra));
  const share = Number(((price - down) / price * 100).toFixed(9));
  return schedule(price, down, share, fees, rate, costs);
}

// Internal listing links carry only the score and financing choices, never commute details.
export function financingQuery(plan?: Financing, profile?: string | null) {
  const params = new URLSearchParams(plan ? {
    ltv: String(plan.ltv_pct), ...(plan.fees_pct != null && { fees_pct: String(plan.fees_pct) }), rate: String(plan.annual_rate_pct),
  } : {});
  if (isValidProfile(profile) && profile !== DEFAULT_PROFILE) params.set('profile', profile);
  return params.size ? '?' + params : '';
}

// The sum of the separately rounded down payment and fees is monotone.
// Find the inclusive price cap in cents so Mongo can filter before pagination.
export function priceForCash(budget: number, ltv: number, fees?: number, commission_free = false) {
  if (ltv === 100 && fees === 0) return undefined;
  let low = 0;
  let high = Math.min(1e12, Math.ceil((budget + 1) * 10000 / (100 - ltv + (fees ?? 6.6))));
  if (financing(high / 100, ltv, fees, defaultRate, { commission_free }).cash_needed_eur <= budget) return undefined;
  while (low + 1 < high) {
    const mid = Math.floor((low + high) / 2);
    if (financing(mid / 100, ltv, fees, defaultRate, { commission_free }).cash_needed_eur <= budget) low = mid;
    else high = mid;
  }
  return low / 100;
}

const euros = new Intl.NumberFormat('en-IE', { style: 'currency', currency: 'EUR', maximumFractionDigits: 0 });
export function eur(value: number) { return euros.format(value); }
