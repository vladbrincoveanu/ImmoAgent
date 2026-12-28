import { NextRequest, NextResponse } from 'next/server';
import { getDb } from '@/lib/mongodb';
import { rankedPurchases } from '@/lib/ranked-purchases';
import { pendingResponse, RankingPending } from '@/lib/ranking-pending';

export const dynamic = 'force-dynamic';

function average(values: number[], scale = 1) {
  const valid = values.filter(Number.isFinite);
  return valid.length ? Math.round(valid.reduce((sum, n) => sum + n, 0) * scale / valid.length) / scale : null;
}

export async function GET(request: NextRequest) {
  const { searchParams } = new URL(request.url);
  const db = getDb();
  if (!db) return NextResponse.json({ error: 'Database unavailable' }, { status: 503 });
  try {
    const { rows } = await rankedPurchases(db, searchParams);
    const total = rows.length;
    const unfinanceable = rows.filter(row => row.estimated_down_pct > 30 && row.bank_score_confidence !== 'low').length;
    const walks = rows.filter(row => row.ubahn_walk_minutes != null);
    const below = rows.filter(row => row.price_vs_avg_pct != null && row.price_vs_avg_pct <= -10).length;
    return NextResponse.json({
      total, visible: searchParams.get('ltv') === 'auto' && searchParams.get('unfinanceable') !== 'true'
        ? total - unfinanceable : total,
      unfinanceable_count: unfinanceable,
      avg_price: average(rows.map(row => row.price_total)),
      avg_price_per_m2: average(rows.map(row => row.price_per_m2)),
      avg_score: average(rows.map(row => row.score), 10),
      district_count: new Set(rows.map(row => row.bezirk).filter(Boolean)).size,
      below_avg_count: below,
      good_transit_count: walks.length ? walks.filter(row => row.ubahn_walk_minutes <= 5).length : null,
      reported_walk_count: walks.length,
      best_deal_pct: total ? Math.round(below * 100 / total) : 0,
    });
  } catch (err) {
    if (err instanceof RankingPending) return pendingResponse();
    console.error('[/api/insights]', err);
    return NextResponse.json({ error: 'Database error' }, { status: 500 });
  }
}
