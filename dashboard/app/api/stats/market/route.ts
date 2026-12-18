import type { NextRequest } from 'next/server';
import { marketAccess } from '@/lib/market-access';
import { buildMarketReport, marketProjection } from '@/lib/market-history';
import { error, privateHeaders } from '@/lib/mcp/access';
import { validateDistrict } from '@/lib/validators';
import { ordinarySale } from '@/lib/purchase-quality';
import { purchasePricePerSqmConditions } from '@/lib/purchase-listing-query';
import { DISTRICT_CENTROIDS } from '@/lib/district-centroids';

export { openMarketPass as POST } from '@/lib/market-access';

const areas = {
  all: { $gt: 0 }, small: { $gt: 0, $lt: 50 }, medium: { $gte: 50, $lt: 80 }, large: { $gte: 80 },
};

export async function GET(req: NextRequest) {
  const db = await marketAccess(req, 'report');
  if (db instanceof Response) return db;
  const query = req.nextUrl.searchParams;
  const district = validateDistrict(query.get('district'));
  const size = query.get('size') ?? 'all';
  if ((query.has('district') && !district) || !Object.hasOwn(areas, size)) return error(400, 'Invalid market filter.');
  try {
    const rows = db.collection('listings').aggregate([
      { $match: { ...ordinarySale, bezirk: { $in: Object.keys(DISTRICT_CENTROIDS) },
        coop_source: { $ne: 'bautraeger_direct' }, price_total: { $gt: 0 },
        area_m2: areas[size as keyof typeof areas], url: { $not: /\/mietwohnungen\/|\/neubauprojekt\//i } } },
      { $match: { $and: purchasePricePerSqmConditions() } },
      { $project: marketProjection },
    ], { maxTimeMS: 12000 });
    return Response.json(await buildMarketReport(rows, district), { headers: privateHeaders });
  } catch (e) {
    console.error('Market history unavailable', e);
    return error(503, 'Market history unavailable.');
  }
}
