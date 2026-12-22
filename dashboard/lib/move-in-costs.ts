import type { Document } from 'mongodb';
import { euros, type Language } from './coop-directory';

type Row = {
  coop_kind?: unknown; own_funds?: unknown; price_total?: unknown; monthly_rent_eur?: unknown;
  deposit_eur?: unknown; deposit_months?: unknown; abloese_eur?: unknown;
  provider_checked_at?: unknown; provider_terms_checked_at?: unknown; transfer_checked_at?: unknown; processed_at?: unknown;
};

const money = (value: number, language: Language) => language === 'de' ? euros(value) : euros(value, 'en').replace(/\.00$/, '');
const known = (value: unknown) => typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;

/** Null means the ad gave no usable amount. Only an explicit "keine" becomes zero. */
export function moveInCosts(row: Row, language: Language = 'en') {
  const de = language === 'de';
  const none = de ? 'Keine' : 'None';
  const eur = known(row.deposit_eur);
  const months = known(row.deposit_months);
  const abloese = known(row.abloese_eur);
  const rent = known(row.coop_kind === 'private_transfer' ? row.monthly_rent_eur : row.price_total);
  const span = months && (de ? `${months} ${months === 1 ? 'Bruttomonatsmiete' : 'Bruttomonatsmieten'}`
    : `${months} ${months === 1 ? 'month’s' : 'months’'} rent`);
  const deposit = eur === 0 ? none : eur ? money(eur, language)
    : span ? rent ? `${de ? 'ca.' : 'About'} ${money(Math.round(rent * months!), language)} (${span})` : span : null;
  const extra = [
    eur ? `+ ${money(eur, language)} ${de ? 'Kaution' : 'deposit'}` : span && `+ ${span} ${de ? 'Kaution' : 'deposit'}`,
    abloese && `+ ${money(abloese, language)} Ablöse`,
  ].filter(Boolean).join(' · ');
  return { deposit, abloese: abloese === 0 ? none : abloese ? money(abloese, language) : null, extra: extra || null };
}

/** What a developer offer states you pay before moving in, and what it leaves open. Keep moveInWithin on the same sums. */
export function moveInTotal(row: Row) {
  const months = known(row.deposit_months), rent = known(row.price_total);
  const costs = {
    contribution: known(row.own_funds),
    deposit: known(row.deposit_eur) ?? (months && rent ? Math.round(rent * months) : null),
    Ablöse: known(row.abloese_eur),
  };
  return {
    stated: Object.values(costs).reduce<number>((sum, cost) => sum + (cost ?? 0), 0),
    missing: Object.entries(costs).filter(([, cost]) => cost == null).map(([name]) => name),
  };
}

/** Offers that state at least one of these costs and stay within the budget with all the ones they state. */
export function moveInWithin(cash: number): Document {
  const amount = (field: string) => ({ $cond: [{ $and: [{ $isNumber: field }, { $gte: [field, 0] }] }, field, null] });
  const months = { $cond: [{ $gt: [amount('$deposit_months'), 0] }, '$deposit_months', null] };
  const costs = [amount('$own_funds'), amount('$abloese_eur'),
    { $ifNull: [amount('$deposit_eur'), { $round: { $multiply: [months, amount('$price_total')] } }] }];
  return { $expr: { $and: [{ $ne: [{ $max: costs }, null] }, { $lte: [{ $round: [{ $sum: costs }, 2] }, cash] }] } };
}

export function shortDate(value: unknown, language: Language = 'en') {
  if (!value) return null;
  const date = typeof value === 'number' ? new Date(value < 1e12 ? value * 1000 : value) : new Date(String(value));
  return Number.isFinite(date.getTime()) ? date.toLocaleDateString(language === 'de' ? 'de-AT' : 'en-GB', {
    day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Europe/Vienna',
  }) : null;
}

/** When we last saw this flat's terms, and where. The provider's own page counts before the MyGEWO feed. */
export function lastChecked(row: Row, language: Language = 'en') {
  const de = language === 'de';
  const [value, source] = row.coop_kind === 'private_transfer'
    ? [row.transfer_checked_at ?? row.processed_at, de ? 'Willhaben-Inserat' : 'Willhaben ad']
    : row.provider_checked_at ? [row.provider_checked_at, de ? 'Anbieterseite' : 'provider’s page']
    : [row.provider_terms_checked_at, 'MyGEWO'];
  const date = shortDate(value, language);
  return date ? { date, source } : null;
}
