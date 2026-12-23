import { purchaseStages } from '@/lib/purchase-quality';
import { NextResponse } from 'next/server';
import { getDb } from '@/lib/mongodb';

export async function GET() {
  try {
    const db = getDb();
    if (!db) {
      return NextResponse.json({ error: 'Database unavailable' }, { status: 503 });
    }

    const stats = await db
      .collection('listings')
      .aggregate<{ _id: string; avg_price_per_m2: number; count: number }>([
        ...purchaseStages({ bezirk: { $nin: [null, ''] } }),
        {
          $group: {
            _id: '$bezirk',
            avg_price_per_m2: { $avg: { $divide: ['$price_total', '$area_m2'] } },
            count: { $sum: 1 },
          },
        },
      ])
      .toArray();

    const districts: Record<string, { avg_price_per_m2: number; count: number }> = {};
    for (const s of stats) {
      if (typeof s._id === 'string' && s._id.length > 0) {
        districts[s._id] = { avg_price_per_m2: Math.round(s.avg_price_per_m2), count: s.count };
      }
    }

    // Averages move slowly. Show the last ones at once and update them in the background.
    return NextResponse.json({ districts }, { headers: { 'Cache-Control': 'public, s-maxage=300, stale-while-revalidate=86400' } });
  } catch (err) {
    console.error('[/api/district-heatmap]', err);
    return NextResponse.json({ error: 'Database error' }, { status: 500 });
  }
}
