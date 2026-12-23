import { getDb } from '@/lib/mongodb';
import { freeListings } from '@/lib/site';
import { filterUmland, loadUmland, umlandFilters } from '@/lib/umland';

export const dynamic = 'force-dynamic';

/** The homes around Vienna a free search shows. /around-vienna checks for Pro and lists the rest. */
export async function GET(request: Request) {
  try {
    const db = getDb();
    if (!db) throw new Error('No database');
    const params = Object.fromEntries(new URL(request.url).searchParams);
    const found = filterUmland((await loadUmland(db)).page, umlandFilters(params));
    return Response.json({ around: { total: found.length, homes: found.slice(0, freeListings) } }, { headers: { 'Cache-Control': 'public, s-maxage=60' } });
  } catch (error) {
    console.error('[/api/more-homes]', error instanceof Error ? error.message : error);
    return Response.json({ error: 'Homes unavailable' }, { status: 503 });
  }
}
