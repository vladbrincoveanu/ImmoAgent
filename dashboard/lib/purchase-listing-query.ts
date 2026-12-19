import type { Document } from 'mongodb';
import { buyerProfile, DEFAULT_PROFILE, REVISED_PROFILES } from './profile';
import { validateMinScore, validateSort } from './validators';
import { selectedSources } from './utils';
import { commissionFreeExpression, isCommissionFree } from './commission-free';
import { energyGrade, energyGradeParam, energyGradeQuery } from './energy-grade';
import { purchaseTenureConditions } from './purchase-tenure';
import { financingParams, priceForCash } from './financing';

// Keep purchase-listing gates aligned with Project/Application/buyer_profiles.py.
const minPricePerM2 = 1000;
const maxPricePerM2 = 20000;

export function plausiblePurchaseRate(eurosPerM2: number) {
  return eurosPerM2 >= minPricePerM2 && eurosPerM2 <= maxPricePerM2;
}

export function purchasePricePerSqmConditions() {
  return [
    { is_genossenschaft: { $ne: true } },
    { $expr: { $gte: [{ $divide: ['$price_total', '$area_m2'] }, minPricePerM2] } },
    { $expr: { $lte: [{ $divide: ['$price_total', '$area_m2'] }, maxPricePerM2] } },
  ];
}

// Only positive disclosures qualify. Missing evidence does not mean a paid fee.
export function purchaseFacts(row: Document) {
  if (row.is_genossenschaft || row.coop_kind === 'private_transfer') return {};
  return { commission_free: isCommissionFree(row) ? true : null, hwb_grade: energyGrade(row) };
}

export function purchaseDisclosures(commissionFree?: boolean, minimumGrade?: string | null): Document[] {
  const conditions = [];
  if (commissionFree) conditions.push({ $expr: commissionFreeExpression() });
  if (minimumGrade) conditions.push(energyGradeQuery(minimumGrade));
  return conditions;
}

// Filter before grouping. A newer repost on another site must not hide a selected ad.
export function sourceStages(params: URLSearchParams) {
  const sources = selectedSources(params.get('sources'));
  if (!sources.length || params.get('genossenschaft') === 'true') return [];
  return [{ $match: { $or: [
    { source_enum: { $in: sources } },
    { source_enum: null, source: { $in: sources } },
  ] } }];
}

// Mongo equivalent of profileScore. Resolve before sorting, counting and limiting.
export function profileScoreExpression(profile: string) {
  const value = { $ifNull: [`$scores.${profile}`, profile === DEFAULT_PROFILE ? '$score' : null] };
  const valid = REVISED_PROFILES.includes(profile)
    ? { $and: [{ $eq: ['$scores_version', 2] }, { $isNumber: value }] } : { $isNumber: value };
  return { $cond: [valid, value, null] };
}

export function listingOrder(params: URLSearchParams): Record<string, 1 | -1> {
  const sort = validateSort(params.get('sort'));
  switch (sort) {
    case 'price_asc': return { _unpriced: 1, price_total: 1 };
    case 'price_desc': return { price_total: -1 };
    case 'date_desc': return { processed_at: -1 };
    case 'area_desc': return { area_m2: -1 };
    case 'score_desc': return params.get('genossenschaft') === 'true'
      ? { processed_at: -1 } : { score: -1, processed_at: -1 };
  }
}

// Apply buyer preferences to the most recent observation, before limiting results.
export function purchasePreferences(params: URLSearchParams) {
  const conditions = purchaseDisclosures(
    params.get('commission_free') === 'true', energyGradeParam(params.get('min_energy_class')),
  );
  conditions.push(...purchaseTenureConditions(params));
  const minScore = validateMinScore(params.get('min_score'));
  if (minScore > 0) {
    const profile = buyerProfile(params.get('profile')).key;
    const score = profileScoreExpression(profile);
    const meetsMinimum = { $gte: [score, minScore] };
    // Default searches have historically included unscored homes. An explicit
    // buyer profile minimum requires a score for that specific profile.
    conditions.push({ $expr: profile === DEFAULT_PROFILE
      ? { $or: [{ $eq: [score, null] }, meetsMinimum] } : meetsMinimum });
  }
  for (const [param, field] of [['min_rooms', 'rooms'], ['min_area', 'area_m2'], ['min_year', 'year_built']]) {
    const minimum = Number(params.get(param));
    if (Number.isFinite(minimum) && minimum > 0) conditions.push({ [field]: { $gte: minimum } });
  }
  const { ltv, fees } = financingParams(params);
  const cash = params.get('max_equity');
  if (ltv != null && cash && Number.isFinite(Number(cash)) && Number(cash) >= 0) {
    const cap = priceForCash(Number(cash), ltv, fees);
    if (cap != null) conditions.push({ price_total: { $lte: cap } });
  }
  return conditions;
}
