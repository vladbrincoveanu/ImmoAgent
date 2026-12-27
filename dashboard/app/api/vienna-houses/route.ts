import type { NextRequest } from 'next/server';
import { privateHeaders } from '@/lib/mcp/access';
import { membership } from '@/lib/mcp/alert-access';
import { getDb } from '@/lib/mongodb';
import { filterHouses, firstHouses, houseFilters, loadHouses, sortHouses } from '@/lib/vienna-houses';

export const dynamic = 'force-dynamic';

/** The houses in the dashboard list. Only Pro gets more than a free search shows. */
export async function GET(request: NextRequest) {
  try {
    const db = getDb();
    if (!db) throw new Error('No database');
    const params = Object.fromEntries(request.nextUrl.searchParams);
    const filters = houseFilters(params);
    const [{ page }, member] = await Promise.all([loadHouses(db, filters),
      params.all ? membership(db, request.cookies) : null]);
    const found = sortHouses(filterHouses(page, filters), params.sort);
    return Response.json(member ? { total: found.length, homes: found } : firstHouses(found),
      { headers: params.all ? privateHeaders : { 'Cache-Control': 'public, s-maxage=60' } });
  } catch (error) {
    console.error('[/api/vienna-houses]', error instanceof Error ? error.message : error);
    return Response.json({ error: 'Houses unavailable' }, { status: 503 });
  }
}
