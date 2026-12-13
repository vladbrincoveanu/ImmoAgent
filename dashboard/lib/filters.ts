import { DEFAULT_PROFILE, isValidProfile } from './profile';

export type SortOption = 'score_desc' | 'price_asc' | 'price_desc' | 'date_desc' | 'area_desc';

const SORT_VALUES: readonly SortOption[] = ['score_desc', 'price_asc', 'price_desc', 'date_desc', 'area_desc'] as const;

function parseSort(raw: string | null): SortOption {
  return SORT_VALUES.includes(raw as SortOption) ? (raw as SortOption) : 'score_desc';
}

export type FilterState = {
  minScore: string;
  district: string;
  sortBy: SortOption;
  maxPrice: string;
  minRooms: string;
  minArea: string;
  minYear: string;
  showUnfinanceable: boolean;
  equity: string;
  rate: string;
  maxEquity: string;
  profile: string;
  belowAvgPct: string;
  destName: string;
  destLat: string;
  destLon: string;
  maxCommute: string;
  genossenschaft: boolean;
};

export function filtersFromParams(searchParams: URLSearchParams): FilterState {
  const rawProfile = searchParams.get('profile');
  return {
    minScore: searchParams.get('min_score') ?? '0',
    district: searchParams.get('district') ?? '',
    sortBy: parseSort(searchParams.get('sort')),
    maxPrice: searchParams.get('max_price') ?? '',
    minRooms: searchParams.get('min_rooms') ?? '',
    minArea: searchParams.get('min_area') ?? '',
    minYear: searchParams.get('min_year') ?? '',
    showUnfinanceable: searchParams.get('unfinanceable') === 'true',
    equity: searchParams.get('equity') ?? '100000',
    rate: searchParams.get('rate') ?? '3.8',
    maxEquity: searchParams.get('max_equity') ?? '',
    profile: isValidProfile(rawProfile) ? (rawProfile as string) : DEFAULT_PROFILE,
    belowAvgPct: searchParams.get('below_avg_pct') ?? '',
    destName: searchParams.get('dest_name') ?? '',
    destLat: searchParams.get('dest_lat') ?? '',
    destLon: searchParams.get('dest_lon') ?? '',
    maxCommute: searchParams.get('max_commute') ?? '',
    genossenschaft: searchParams.get('genossenschaft') === 'true',
  };
}

export type Requirements = Pick<FilterState, 'minRooms' | 'minArea' | 'minYear'>;

export function setHomeRequirements(params: URLSearchParams, filters: Requirements) {
  if (filters.minRooms) params.set('min_rooms', filters.minRooms);
  if (filters.minArea) params.set('min_area', filters.minArea);
  if (filters.minYear) params.set('min_year', filters.minYear);
}

export function paramsFromFilters(filters: FilterState): URLSearchParams {
  const params = new URLSearchParams();
  if (filters.minScore && filters.minScore !== '0') params.set('min_score', filters.minScore);
  if (filters.district) params.set('district', filters.district);
  if (filters.sortBy && filters.sortBy !== 'score_desc') params.set('sort', filters.sortBy);
  if (filters.maxPrice) params.set('max_price', filters.maxPrice);
  setHomeRequirements(params, filters);
  if (filters.showUnfinanceable) params.set('unfinanceable', 'true');
  if (filters.equity && filters.equity !== '100000') params.set('equity', filters.equity);
  if (filters.rate && filters.rate !== '3.8') params.set('rate', filters.rate);
  if (filters.maxEquity) params.set('max_equity', filters.maxEquity);
  if (filters.belowAvgPct) params.set('below_avg_pct', filters.belowAvgPct);
  if (filters.destName) {
    params.set('dest_name', filters.destName);
    if (filters.destLat) params.set('dest_lat', filters.destLat);
    if (filters.destLon) params.set('dest_lon', filters.destLon);
  }
  if (filters.maxCommute) params.set('max_commute', filters.maxCommute);
  if (filters.genossenschaft) params.set('genossenschaft', 'true');
  if (filters.profile && filters.profile !== DEFAULT_PROFILE) params.set('profile', filters.profile);
  return params;
}
