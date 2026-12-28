import { assessmentOrAd, routedMinutes } from '@/lib/ranked-purchases';
import { pendingResponse } from '@/lib/ranking-pending';
import { distinctHomes } from '@/lib/purchase-homes';
import { currentListingById, walkMinutes } from '@/lib/purchase-quality';
import { NextRequest, NextResponse } from 'next/server';
import { getDb, ObjectId } from '@/lib/mongodb';

export async function GET(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const db = getDb();
  if (!db) return NextResponse.json({ error: 'Database unavailable' }, { status: 503 });

  const { id } = await params;
  let oid: ObjectId;
  try { oid = new ObjectId(id); }
  catch { return NextResponse.json({ error: 'Invalid listing ID' }, { status: 400 }); }

  const raw = await currentListingById(db, oid);
  if (!raw || raw.is_genossenschaft || raw.coop_kind === 'private_transfer') {
    return NextResponse.json({ error: 'Not found' }, { status: 404 });
  }
  const assessment = await assessmentOrAd(db, raw);
  if (assessment.pending) return pendingResponse();
  const { row, market, check } = assessment;
  const district = row.bezirk;
  if (!district) return NextResponse.json({ error: 'No district' }, { status: 422 });
  // Use the very same district snapshot and population as the card comparison.
  const homes = distinctHomes(market.rows).filter(home => !home.price_on_request && home.price_total > 0 && !home.price_excluded);
  function mean(key: string, scale = 1) {
    const values = homes.map(home => key === 'ubahn_walk_minutes'
      ? routedMinutes(home.ranking) ?? walkMinutes(home) : home[key]).filter(Number.isFinite);
    return values.length ? Math.round(values.reduce((sum, n) => sum + n, 0) * scale / values.length) / scale : null;
  }
  const prices = homes.map(home => home.price_total).filter(Number.isFinite);
  return NextResponse.json({
    district, total_in_district: homes.length,
    avg_price: mean('price_total'), avg_price_per_m2: mean('price_per_m2'),
    min_price: prices.length ? Math.min(...prices) : null, max_price: prices.length ? Math.max(...prices) : null,
    avg_area: mean('area_m2', 10), avg_rooms: mean('rooms', 10),
    this_listing: {
      price: row.price_total, price_per_m2: row.price_per_m2 ? Math.round(row.price_per_m2) : null,
      price_per_m2_vs_avg_pct: check.price_vs_avg_pct, price_sample: check.price_sample,
    },
    matching_budget: homes.filter(home => home.package_eur > 0 && home.package_eur <= 500000).length,
    avg_ubahn_minutes: mean('ubahn_walk_minutes', 10), avg_school_minutes: mean('school_walk_minutes', 10),
  });
}
