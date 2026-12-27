import { ENERGY_GRADES, normalizeEnergyGrade } from './energy-grade';
import type { FilterState } from './filters';
import type { ListingBase } from './types';
import { formatPrice } from './utils';
import { validateDistrict } from './validators';
import type { walkLimit } from './walk-limit';

// Only broaden an empty API page. Keep the buyer's websites, tenure exclusions
// and financing scenario. Stay in the chosen district if other limits can move.
export function alternativeSearch(params: URLSearchParams) {
  const budget = params.has('max_price') || params.has('max_equity');
  const limits = ['min_score', 'max_price', 'max_equity', 'below_avg_pct', 'min_year', 'min_energy_class', 'commission_free'];
  // Small flats can otherwise take all 100 places before we compare prices.
  if (!budget) limits.push('min_rooms', 'min_area');
  const query = new URLSearchParams(params);
  if (limits.some(key => params.has(key))) {
    for (const key of limits) query.delete(key);
  } else if (params.has('district')) {
    query.delete('district');
  } else if (params.get('unfinanceable') === 'false') {
    query.delete('unfinanceable');
  } else return null;

  if (budget || params.has('below_avg_pct')) {
    query.delete('include_price_on_request');
    query.set('sort', 'price_asc');
  } else if (params.has('min_area')) query.set('sort', 'area_desc');
  query.set('limit', '100');
  return query;
}

export function purchaseMatches<T extends ListingBase & { alternative?: boolean }>(
  listings: T[], filters: FilterState, walk: ReturnType<typeof walkLimit>,
) {
  const matches: T[] = [];
  const alternatives: { listing: T; reason: string; misses: number; distance: number; unknownWalk: boolean }[] = [];
  const { ltv, showUnfinanceable, commissionFree } = filters;
  const price = filters.maxPrice ? Number(filters.maxPrice) : Infinity;
  const equity = filters.maxEquity ? Number(filters.maxEquity) : Infinity;
  const discount = Number(filters.belowAvgPct);
  const rooms = Number(filters.minRooms);
  const area = Number(filters.minArea);
  const year = Number(filters.minYear);
  const score = Number(filters.minScore);
  const districts = filters.district.split(',').map(validateDistrict).filter(Boolean);
  const grade = normalizeEnergyGrade(filters.minEnergyClass);

  for (const listing of listings) {
    const reasons: string[] = [];
    let distance = 0;
    function miss(reason: string, gap = 1) {
      reasons.push(reason);
      distance += gap;
    }
    const down = listing.estimated_down_pct;
    if (!ltv && !showUnfinanceable && down != null && down > 30 && listing.bank_score_confidence !== 'low') {
      miss(`~${down}% down payment`, (down - 30) / 30);
    }
    const cash = ltv ? listing.financing?.cash_needed_eur : listing.estimated_equity_eur;
    const total = listing.package_eur === undefined ? listing.price_total : listing.package_eur;
    if (total == null && (Number.isFinite(price) || Number.isFinite(equity))) miss('Full price unknown');
    if (total != null && total > price) {
      const extra = total - price;
      miss(`${formatPrice(extra)} over budget`, extra / Math.max(1, price));
    }
    if (cash != null && cash > equity) {
      const extra = cash - equity;
      miss(`${formatPrice(extra)} over ${ltv ? 'cash' : 'equity'} limit`, extra / Math.max(1, equity));
    }
    if (filters.belowAvgPct && Number.isFinite(discount)) {
      const pct = listing.price_vs_avg_pct;
      if (pct == null) miss('District median unknown');
      else if (pct > -discount) {
        miss(`${Math.abs(pct)}% ${pct > 0 ? 'above' : 'below'} district median per m²`, (pct + discount) / 100);
      }
    }
    const time = walk?.estimate(listing);
    const unknownWalk = !!walk && !walk.includeUnknown && time == null;
    if (unknownWalk) miss('Walk time unknown');
    if (walk && time != null && time > walk.minutes) {
      const extra = time - walk.minutes;
      miss(`~${time} min walk · ${extra.toLocaleString('en')} min over`, extra / walk.minutes);
    }

    // Only the separate wider search can miss these server-side requirements.
    if (listing.alternative) {
      if (districts.length && !districts.includes(listing.bezirk ?? null)) miss(listing.bezirk ? `In ${listing.bezirk} Wien` : 'District unknown');
      if (commissionFree && !listing.commission_free) miss('Commission may apply');
      if (grade) {
        const actual = normalizeEnergyGrade(listing.hwb_grade);
        if (!actual) miss('HWB unknown');
        else {
          const gap = ENERGY_GRADES.indexOf(actual) - ENERGY_GRADES.indexOf(grade);
          if (gap > 0) miss(`HWB ${actual} instead of ${grade}`, gap / ENERGY_GRADES.length);
        }
      }
      if (rooms > (listing.rooms ?? 0)) {
        miss(listing.rooms == null ? 'Rooms unknown' : `${listing.rooms} of ${rooms} rooms`, 1 - (listing.rooms ?? 0) / rooms);
      }
      if (area > (listing.area_m2 ?? 0)) {
        const gap = area - (listing.area_m2 ?? 0);
        miss(listing.area_m2 == null ? 'Size unknown' : `${gap.toLocaleString('en')} m² smaller`, gap / area);
      }
      if (year > (listing.year_built ?? 0)) {
        miss(listing.year_built ? `Built in ${listing.year_built}` : 'Year built unknown', 1 - (listing.year_built ?? 0) / year);
      }
      if (listing.score != null && listing.score < score) {
        miss(`Score ${listing.score} instead of ${score}`, 1 - listing.score / score);
      }
    }
    if (!reasons.length) {
      if (!listing.alternative) matches.push(listing);
    } else {
      alternatives.push({ listing, reason: reasons.join(' · '), misses: reasons.length, distance, unknownWalk });
    }
  }

  // Preserve the selected order on ties. Never put an unverified walk alongside
  // a measured overrun or count a suggestion as an exact match.
  const verified = alternatives.filter(row => !row.unknownWalk);
  const closest = matches.length ? [] : (verified.length ? verified : alternatives)
    .sort((a, b) => a.misses - b.misses || a.distance - b.distance).slice(0, 3);
  return { matches, closest };
}
