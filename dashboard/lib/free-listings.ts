import { filtersFromParams } from './filters';
import { isDefaultPurchasePage } from './first-purchase-page';
import { membership } from './mcp/alert-access';
import { freeListings } from './site';
import { walkLimit } from './walk-limit';
import type { NextRequest } from 'next/server';
import type { Db } from 'mongodb';

type Walk = NonNullable<ReturnType<typeof walkLimit>>;
type Row = Parameters<Walk['matches']>[0] & { price_vs_avg_pct?: number | null };
type Page<T> = { listings: T[]; inventoryTotal: number | null; nextOffset: number | null };

/** Pro lists every home for sale. Co-op rentals are free for everyone. */
export async function needsPro(db: Db, req: NextRequest, params: URLSearchParams) {
  return params.get('genossenschaft') !== 'true' && !await membership(db, req.cookies);
}

/** Limits a free search to its best homes. The browser would drop homes that miss the buyer's down payment,
 * walking or discount limit, so apply those before choosing. */
export function freeSearch(input: URLSearchParams) {
  const params = new URLSearchParams(input);
  const filters = filtersFromParams(params);
  const walk = walkLimit(filters.maxCommute, filters.destLat, filters.destLon, filters.includeUnknownWalk);
  const discount = Number(filters.belowAvgPct);
  params.delete('offset');
  if (!filters.ltv && !filters.showUnfinanceable) params.set('unfinanceable', 'false');
  // Each search caps this at its own maximum. Keep the shared first page on its cached size.
  if (input.has('focus') && input.get('limit') === '1') params.set('limit', '1');
  else if (walk || discount) params.set('limit', '200');
  else if (!isDefaultPurchasePage(params)) params.set('limit', String(freeListings + 1));

  function pick<T extends Row>(rows: T[], more = false) {
    // Homes past the walking limit come last, nearest first, for the closest matches.
    const overrun = (row: T) => !walk || walk.matches(row) ? 0 : walk.estimate(row) ?? Number.MAX_SAFE_INTEGER;
    const found = rows.filter(row => !discount || row.price_vs_avg_pct == null || row.price_vs_avg_pct <= -discount)
      .sort((a, b) => overrun(a) - overrun(b));
    return { listings: found.slice(0, freeListings),
      locked: more || found.filter(row => !overrun(row)).length > freeListings };
  }

  function page<T extends Row, P extends Page<T>>(result: P & Page<T>) {
    const picked = pick(result.listings, result.nextOffset !== null);
    return { ...result, ...picked, total: picked.listings.length, nextOffset: null,
      // These limits can apply after the count, which would then overstate what Pro adds.
      inventoryTotal: walk || discount ? null : result.inventoryTotal };
  }

  return { params, pick, page };
}
