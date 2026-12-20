export type ContributionEstimate = { min: number; max: number };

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
