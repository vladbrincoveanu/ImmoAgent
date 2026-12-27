import { selectedSources } from './utils';
import { energyGradeParam } from './energy-grade';
import { defaultRate, defaultLtv, financingParams, financingQuery, percent, type Financing } from './financing';
import { DEFAULT_PROFILE, isValidProfile } from './profile';

export type SortOption = 'score_desc' | 'price_asc' | 'price_desc' | 'date_desc' | 'area_desc';

const SORT_VALUES: readonly SortOption[] = ['score_desc', 'price_asc', 'price_desc', 'date_desc', 'area_desc'] as const;

function parseSort(raw: string | null): SortOption {
  return SORT_VALUES.includes(raw as SortOption) ? (raw as SortOption) : 'score_desc';
}

export type FilterState = {
  homeType: '' | 'apartment' | 'house';
  minScore: string;
  district: string;
  sortBy: SortOption;
  maxPrice: string;
  minRooms: string;
  minArea: string;
  minYear: string;
  minFloor: string;
  lift: boolean;
  balcony: boolean;
  condition: string;
  maxUbahn: string;
  commissionFree: boolean;
  includeIndefinitelyRented: boolean;
  includeLeasehold: boolean;
  includePriceOnRequest: boolean;
  minEnergyClass: string;
  sources: string;
  showUnfinanceable: boolean;
  ltv: string;
  fees: string;
  rate: string;
  maxEquity: string;
  profile: string;
  belowAvgPct: string;
  destName: string;
  destLat: string;
  destLon: string;
  maxCommute: string;
  includeUnknownWalk: boolean;
  genossenschaft: boolean;
};

export function filtersFromParams(searchParams: Pick<URLSearchParams, 'get'>, pathname?: string): FilterState {
  const rawProfile = searchParams.get('profile');
  // Only the map can switch to co-ops. Its list link can carry the map flag.
  const genossenschaft = pathname !== '/dashboard' && searchParams.get('genossenschaft') === 'true';
  const homeType = searchParams.get('type');
  return {
    homeType: homeType === 'apartment' || homeType === 'house' ? homeType : '',
    minScore: searchParams.get('min_score') ?? '0',
    district: searchParams.get('district') ?? '',
    sortBy: parseSort(searchParams.get('sort')),
    maxPrice: searchParams.get('max_price') ?? '',
    minRooms: searchParams.get('min_rooms') ?? '',
    minArea: searchParams.get('min_area') ?? '',
    minFloor: !genossenschaft && /^\d{1,2}$/.test(searchParams.get('min_floor') ?? '') ? searchParams.get('min_floor')! : '',
    lift: !genossenschaft && searchParams.get('lift') === 'true',
    balcony: !genossenschaft && searchParams.get('balcony') === 'true',
    condition: !genossenschaft && ['renovation', 'good', 'new'].includes(searchParams.get('condition') ?? '')
      ? searchParams.get('condition')! : '',
    maxUbahn: !genossenschaft && ['5', '10', '15'].includes(searchParams.get('max_ubahn_walk') ?? '')
      ? searchParams.get('max_ubahn_walk')! : '',
    minYear: genossenschaft ? '' : searchParams.get('min_year') ?? '',
    commissionFree: !genossenschaft && searchParams.get('commission_free') === 'true',
    includeIndefinitelyRented: !genossenschaft && searchParams.get('include_indefinitely_rented') === 'true',
    includeLeasehold: !genossenschaft && searchParams.get('include_leasehold') === 'true',
    includePriceOnRequest: !genossenschaft && searchParams.get('include_price_on_request') === 'true',
    sources: genossenschaft ? '' : selectedSources(searchParams.get('sources')).join(','),
    minEnergyClass: genossenschaft ? '' : energyGradeParam(searchParams.get('min_energy_class')) ?? '',
    showUnfinanceable: searchParams.get('unfinanceable') === 'true',
    ltv: financingParams(searchParams).ltv?.toString() ?? '',
    fees: percent(searchParams.get('fees_pct')) != null ? searchParams.get('fees_pct')! : '',
    rate: searchParams.get('rate') ?? String(defaultRate),
    maxEquity: searchParams.get('max_equity') ?? '',
    profile: isValidProfile(rawProfile) ? (rawProfile as string) : DEFAULT_PROFILE,
    belowAvgPct: searchParams.get('below_avg_pct') ?? '',
    destName: searchParams.get('dest_name') ?? '',
    destLat: searchParams.get('dest_lat') ?? '',
    destLon: searchParams.get('dest_lon') ?? '',
    maxCommute: searchParams.get('max_commute') ?? '',
    includeUnknownWalk: searchParams.get('include_unknown_walk') === 'true',
    genossenschaft,
  };
}

// Internal listing and map links need the same score and eligibility rules.
// Keep private destinations, cash limits and arbitrary parameters out of the new tab.
export function listingSearch(params: Pick<URLSearchParams, 'get'>, plan?: Financing) {
  const filters = filtersFromParams(params);
  const search = paramsFromFilters({ ...filters, profile: DEFAULT_PROFILE, destName: '', maxEquity: '',
    minScore: filters.genossenschaft ? '0' : filters.minScore, ltv: String(defaultLtv), fees: '', rate: '' });
  const scenario = financingQuery(plan, filters.genossenschaft ? null : filters.profile);
  for (const [key, value] of new URLSearchParams(scenario)) search.set(key, value);
  // The buyer's cash can lower this home's loan. Links back to the search still need the highest share they accept.
  const { ltv } = financingParams(params);
  if (plan && ltv != null && plan.ltv_pct !== ltv) search.set('max_ltv', String(ltv));
  return search;
}

export type Requirements = Pick<FilterState, 'minRooms' | 'minArea' | 'minYear' | 'minFloor' | 'lift' | 'balcony' | 'condition' | 'maxUbahn' | 'commissionFree' | 'minEnergyClass'
  | 'includeIndefinitelyRented' | 'includeLeasehold' | 'includePriceOnRequest' | 'sources'>;

export function setHomeRequirements(params: URLSearchParams, filters: Requirements & { genossenschaft?: boolean }) {
  if (filters.minRooms) params.set('min_rooms', filters.minRooms);
  if (filters.minArea) params.set('min_area', filters.minArea);
  if (filters.genossenschaft) return;
  if (filters.minFloor) params.set('min_floor', filters.minFloor);
  if (filters.lift) params.set('lift', 'true');
  if (filters.balcony) params.set('balcony', 'true');
  if (filters.condition) params.set('condition', filters.condition);
  if (filters.maxUbahn) params.set('max_ubahn_walk', filters.maxUbahn);
  if (filters.minYear) params.set('min_year', filters.minYear);
  if (filters.sources) params.set('sources', filters.sources);
  if (filters.commissionFree) params.set('commission_free', 'true');
  if (filters.includeIndefinitelyRented) params.set('include_indefinitely_rented', 'true');
  if (filters.includeLeasehold) params.set('include_leasehold', 'true');
  if (filters.includePriceOnRequest) params.set('include_price_on_request', 'true');
  if (filters.minEnergyClass) params.set('min_energy_class', filters.minEnergyClass);
}

export function setFinancingParams(params: URLSearchParams, filters: Pick<FilterState, 'ltv' | 'fees' | 'maxEquity'>) {
  if (filters.ltv !== String(defaultLtv)) params.set('ltv', filters.ltv || 'auto');
  if (filters.fees) params.set('fees_pct', filters.fees);
  if (filters.maxEquity) params.set('max_equity', filters.maxEquity);
}

// A free search picks its homes on the server, so it needs the walking limit too.
export function setWalkParams(params: URLSearchParams,
  filters: Pick<FilterState, 'destLat' | 'destLon' | 'maxCommute' | 'includeUnknownWalk'>) {
  if (!filters.destLat || !filters.destLon || !filters.maxCommute) return;
  params.set('dest_lat', filters.destLat);
  params.set('dest_lon', filters.destLon);
  params.set('max_commute', filters.maxCommute);
  if (filters.includeUnknownWalk) params.set('include_unknown_walk', 'true');
}

/** The co-op map's filters under the names /coop reads. */
export function coopListSearch(filters: FilterState): URLSearchParams {
  const params = new URLSearchParams();
  if (filters.district) params.set('bezirk', filters.district);
  if (filters.maxPrice) params.set('rent_max', filters.maxPrice);
  if (filters.minRooms) params.set('rooms_min', filters.minRooms);
  if (filters.minArea) params.set('area_min', filters.minArea);
  return params;
}

export function paramsFromFilters(filters: FilterState): URLSearchParams {
  const params = new URLSearchParams();
  if (filters.homeType) params.set('type', filters.homeType);
  if (filters.minScore && filters.minScore !== '0') params.set('min_score', filters.minScore);
  if (filters.district) params.set('district', filters.district);
  if (filters.sortBy && filters.sortBy !== 'score_desc') params.set('sort', filters.sortBy);
  if (filters.maxPrice) params.set('max_price', filters.maxPrice);
  setHomeRequirements(params, filters);
  if (filters.showUnfinanceable) params.set('unfinanceable', 'true');
  setFinancingParams(params, filters);
  if (filters.rate && filters.rate !== String(defaultRate)) params.set('rate', filters.rate);
  if (filters.belowAvgPct) params.set('below_avg_pct', filters.belowAvgPct);
  if (filters.destName) {
    params.set('dest_name', filters.destName);
    if (filters.destLat) params.set('dest_lat', filters.destLat);
    if (filters.destLon) params.set('dest_lon', filters.destLon);
  }
  if (filters.destName && filters.maxCommute) {
    params.set('max_commute', filters.maxCommute);
    if (filters.includeUnknownWalk) params.set('include_unknown_walk', 'true');
  }
  if (filters.genossenschaft) params.set('genossenschaft', 'true');
  if (filters.profile && filters.profile !== DEFAULT_PROFILE) params.set('profile', filters.profile);
  return params;
}
