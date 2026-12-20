/**
 * Single source of truth for buyer profile list + display labels on the client.
 * MUST be kept in sync with Project/Application/buyer_profiles.py BUYER_PROFILES keys.
 * Drift test: Tests/test_profile_sync.py asserts equality.
 */

export interface ProfileMeta {
  key: string;
  label: string;
  description: string;
}

export const PROFILES: ProfileMeta[] = [
  { key: 'default', label: 'Default', description: 'Purchase list scores reflect neighbourhood preferences, verified walks and comparable asking prices.' },
  { key: 'owner_occupier', label: 'Owner-Occupier', description: 'Favors newer homes, lower heating demand and less renovation work.' },
  { key: 'diy_renovator', label: 'DIY Renovator', description: 'Favors low prices per m² and homes with more estimated renovation work.' },
  { key: 'growing_family', label: 'Growing Family', description: 'Favors more rooms, larger homes and shorter estimated walks to school.' },
  { key: 'urban_professional', label: 'Urban Professional', description: 'Favors short U-Bahn walks, outdoor space and newer buildings.' },
  { key: 'eco_conscious', label: 'Eco-Conscious', description: 'Favors lower heating demand (HWB), newer buildings and U-Bahn access.' },
  { key: 'retiree', label: 'Retiree', description: 'Favors a lift or ground floor, less renovation work and outdoor space.' },
  { key: 'budget_buyer', label: 'Budget Buyer', description: 'Favors low prices per m². Set Max price to cap the total cost.' },
  { key: 'prime_new_build', label: 'Prime New Build', description: 'Favors recent construction, less renovation work and U-Bahn access.' },
  { key: 'bank_loan_ready', label: 'Bank Loan Ready', description: 'Weighs price per m², heating demand and condition. Only a lender can confirm loan approval.' },
];

export const PROFILE_KEYS: string[] = PROFILES.map((p) => p.key);

export const DEFAULT_PROFILE = 'default';

export function isValidProfile(s: string | null | undefined): s is string {
  return typeof s === 'string' && PROFILE_KEYS.includes(s);
}

export function buyerProfile(key: unknown): ProfileMeta {
  return PROFILES.find(p => p.key === key) ?? PROFILES[0];
}

// Version 2 changed only these criteria. Keep all other scores usable during refresh.
export const REVISED_PROFILES = ['diy_renovator', 'retiree', 'bank_loan_ready'];

export function currentScores(row: Record<string, unknown>) {
  const scores = row.scores as Record<string, number | null> | undefined;
  if (!scores || row.is_genossenschaft || row.coop_kind === 'private_transfer') return null;
  if (row.scores_version === 2) return scores;
  return Object.fromEntries(Object.entries(scores).filter(([key]) => !REVISED_PROFILES.includes(key)));
}

// Legacy scores have no confirmed profile. Never present one as a personalized score.
export function profileScore(row: Record<string, unknown>, profile = DEFAULT_PROFILE): number | null {
  if (row.is_genossenschaft || row.coop_kind === 'private_transfer') return null;
  const score = currentScores(row)?.[profile] ?? (profile === DEFAULT_PROFILE ? row.score : null);
  return typeof score === 'number' && Number.isFinite(score) ? score : null;
}
