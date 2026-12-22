import { getDb } from '@/lib/mongodb';
import { freeListings } from '@/lib/site';
import { filterUmland, loadUmland, umlandFilters } from '@/lib/umland';
import { filterHouses, houseFilters, loadHouses } from '@/lib/vienna-houses';

export const dynamic = 'force-dynamic';

const free = <T>(found: T[]) => ({ total: found.length, homes: found.slice(0, freeListings) });

/** The homes a free search shows. /vienna-houses and /around-vienna check for Pro and list the rest. */
export async function GET(request: Request) {
  try {
    const db = getDb();
    if (!db) throw new Error('No database');
    const params = Object.fromEntries(new URL(request.url).searchParams);
    const [houses, around] = await Promise.all([loadHouses(db), loadUmland(db)]);
    return Response.json({
      houses: free(params.type === 'apartment' ? [] : filterHouses(houses.page, houseFilters(params))),
      around: free(filterUmland(around.page, umlandFilters(params))),
    }, { headers: { 'Cache-Control': 'public, s-maxage=60' } });
  } catch (error) {
    console.error('[/api/more-homes]', error instanceof Error ? error.message : error);
    return Response.json({ error: 'Homes unavailable' }, { status: 503 });
  }
}
