export type ContributionEstimate = { min: number; max: number };
export type ComparableContribution = { amount_eur: number; sample_size: number };
export type ComparableLabel = { amount: string; basis: string };

// Keep inferred amounts separate from every disclosure, including an explicit zero.
export function comparableContribution(row: {
  own_funds?: unknown; contribution_estimate_eur?: unknown; original_contribution_eur?: unknown;
  comparable_contribution?: unknown;
}): ComparableContribution | null {
  const value = row.comparable_contribution;
  if (row.own_funds != null || row.contribution_estimate_eur != null || row.original_contribution_eur != null ||
      !value || typeof value !== 'object' || !('amount_eur' in value) || !('sample_size' in value)) return null;
  const { amount_eur, sample_size } = value;
  return typeof amount_eur === 'number' && Number.isSafeInteger(amount_eur) && amount_eur > 0 &&
    typeof sample_size === 'number' && Number.isSafeInteger(sample_size) && sample_size >= 2
    ? { amount_eur, sample_size } : null;
}

export function comparableLabel(row: Parameters<typeof comparableContribution>[0], language: 'en' | 'de' = 'en'): ComparableLabel | null {
  const value = comparableContribution(row);
  if (!value) return null;
  const { amount_eur, sample_size } = value;
  return language === 'de'
    ? { amount: 'ca. ' + de.format(amount_eur) + ' €', basis: sample_size + ' Vergleichsangebote · unsicher' }
    : { amount: 'Est. €' + en.format(amount_eur), basis: 'Based on ' + sample_size + ' comparable listings · Low confidence' };
}

// Only numeric bounds can leave the ad. Equal bounds mean one approximate quote.
export function contributionEstimate(value: unknown): ContributionEstimate | null {
  if (!value || typeof value !== 'object' || !('min' in value) || !('max' in value)) return null;
  const { min, max } = value;
  return typeof min === 'number' && typeof max === 'number' && min >= 0 && max >= min && Number.isFinite(max)
    ? { min, max } : null;
}

const en = new Intl.NumberFormat('en-GB', { maximumFractionDigits: 2 });
const de = new Intl.NumberFormat('de-AT', { maximumFractionDigits: 2 });

export function originalShareLabel(value: unknown, language: 'en' | 'de' = 'en'): string | null {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return null;
  return language === 'de' ? 'Ursprünglich ' + de.format(value) + ' €' : 'Original share €' + en.format(value);
}

export function estimateLabel(value: unknown, language: 'en' | 'de' = 'en'): string | null {
  const estimate = contributionEstimate(value);
  if (!estimate) return null;
  const { min, max } = estimate;
  if (language === 'de') return 'ca. ' + de.format(min) + (max > min ? '–' + de.format(max) : '') + ' €';
  return 'Est. €' + en.format(min) + (max > min ? '–€' + en.format(max) : '');
}
