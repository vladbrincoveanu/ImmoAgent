import { priceForCash, financingParams } from './financing';
import { paramsFromFilters, type FilterState } from './filters';
import { validateDistrict } from './validators';

/** The search for houses, or null when a filter needs facts that house ads don't give us. */
export function houseQuery(filters: FilterState) {
  const { homeType, minScore, minYear, commissionFree, minEnergyClass, belowAvgPct, maxCommute, destLat, destLon,
    includeUnknownWalk, district, maxPrice, maxEquity, minRooms, minArea, sources, sortBy } = filters;
  if (filters.lift || filters.minFloor || filters.balcony || filters.condition) return null;
  if (homeType === 'apartment' || Number(minScore) || minYear || commissionFree || minEnergyClass || belowAvgPct
    || (maxCommute && destLat && destLon && !includeUnknownWalk)) return null;
  // Without a chosen loan share, estimate the cash as for a home without a bank estimate.
  const { ltv = 80, fees } = financingParams(paramsFromFilters(filters));
  const affordable = maxEquity ? Math.max(1, priceForCash(Number(maxEquity), ltv, fees) ?? Infinity) : Infinity;
  const price = Math.min(Number(maxPrice) || Infinity, affordable);
  return new URLSearchParams(Object.entries({
    // Saved searches can use 2 or 02 instead of 1020.
    district: district.split(',').map(validateDistrict).filter(Boolean).join(','), maxPrice: price < Infinity ? String(price) : '', minRooms, minArea, sources,
    include_indefinitely_rented: filters.includeIndefinitelyRented ? 'true' : '',
    include_leasehold: filters.includeLeasehold ? 'true' : '',
    sort: sortBy === 'price_desc' || sortBy === 'area_desc' || sortBy === 'date_desc' ? sortBy : '',
  }).filter(([, value]) => value)).toString();
}
