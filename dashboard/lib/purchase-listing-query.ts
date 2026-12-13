import { financingParams, priceForCash } from './financing';

// Keep purchase-listing gates aligned with Project/Application/buyer_profiles.py.
export function purchasePricePerSqmConditions() {
  return [
    { is_genossenschaft: { $ne: true } },
    { $expr: { $gte: [{ $divide: ['$price_total', '$area_m2'] }, 1000] } },
    { $expr: { $lte: [{ $divide: ['$price_total', '$area_m2'] }, 20000] } },
  ];
}

// Apply buyer preferences to the most recent observation, before limiting results.
export function purchasePreferences(params: URLSearchParams) {
  const conditions = [];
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
