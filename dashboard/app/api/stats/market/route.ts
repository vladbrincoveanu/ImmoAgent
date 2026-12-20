import { purchaseTabs } from '@/lib/default-tab-cache';
import type { NextRequest } from 'next/server';
import { marketAccess } from '@/lib/market-access';
import { areas, loadMarketReport } from '@/lib/market-report';
import { error, privateHeaders } from '@/lib/mcp/access';
import { validateDistrict } from '@/lib/validators';

export { openMarketSession as POST, endMarketSession as DELETE } from '@/lib/market-access';

export async function GET(req: NextRequest) {
  const db = await marketAccess(req, 'report');
  if (db instanceof Response) return db;
  const query = req.nextUrl.searchParams;
  const district = validateDistrict(query.get('district'));
  const size = query.get('size') ?? 'all';
  if ((query.has('district') && !district) || !Object.hasOwn(areas, size)) return error(400, 'Invalid market filter.');
  try {
    // Only the aggregate is shared. Every request still verifies the session and quota above.
    const report = !district && size === 'all'
      ? (await purchaseTabs.read('market', () => loadMarketReport(db, null, 'all'))).page
      : await loadMarketReport(db, district, size as keyof typeof areas);
    return Response.json(report, { headers: privateHeaders });
  } catch (e) {
    console.error('Market history unavailable', e);
    return error(503, 'Market history unavailable.');
  }
}
