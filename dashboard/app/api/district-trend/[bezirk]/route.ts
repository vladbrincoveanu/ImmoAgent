import { purchaseStages } from '@/lib/purchase-quality';
import { coerceDateExpr } from '@/lib/mongo-date';
import { NextRequest, NextResponse } from 'next/server';
import { getDb } from '@/lib/mongodb';

export const dynamic = 'force-dynamic';

export async function GET(
  _req: NextRequest,
  { params }: { params: Promise<{ bezirk: string }> }
) {
  const db = getDb();
  if (!db) return NextResponse.json({ error: 'Database unavailable' }, { status: 503 });

  const { bezirk } = await params;

  // Aggregate listings by month over the last 12 months.
  const since = new Date(Date.now() - 365 * 86400000);

  const trend = await db.collection('listings').aggregate<{
    _id: { y: number; m: number };
    avg_price: number;
    avg_price_per_m2: number;
    count: number;
  }>([
    ...purchaseStages({
      bezirk, purchase_reserved: { $ne: true }, url_is_valid: { $ne: false }, listing_status: { $ne: 'taken' },
      price_total: { $gt: 0 }, area_m2: { $gt: 0 },
    }, true),
    {
      $addFields: {
        dt: coerceDateExpr({ $ifNull: ['$first_scraped_at', '$processed_at'] }),
        price_per_m2: { $divide: ['$price_total', '$area_m2'] },
      },
    },
    { $match: { dt: { $gte: since } } },
    {
      $group: {
        _id: { y: { $year: '$dt' }, m: { $month: '$dt' } },
        avg_price: { $avg: '$price_total' },
        avg_price_per_m2: { $avg: '$price_per_m2' },
        count: { $sum: 1 },
      },
    },
    { $sort: { '_id.y': 1, '_id.m': 1 } },
  ]).toArray();

  return NextResponse.json({
    bezirk,
    months: trend.map((t) => ({
      ym: `${t._id.y}-${String(t._id.m).padStart(2, '0')}`,
      avg_price: Math.round(t.avg_price),
      avg_price_per_m2: Math.round(t.avg_price_per_m2),
      count: t.count,
    })),
  // Like the heatmap, show the last averages at once and update them in the background.
  }, trend.length ? { headers: { 'Cache-Control': 'public, s-maxage=300, stale-while-revalidate=86400' } } : undefined);
}
