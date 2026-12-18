import { marketAccess } from '@/lib/market-access';
import { privateHeaders } from '@/lib/mcp/access';
import { NextRequest, NextResponse } from 'next/server';
import { coerceDateExpr } from '@/lib/mongo-date';

export async function GET(request: NextRequest) {
  const db = await marketAccess(request);
  if (db instanceof Response) return db;

  const { searchParams } = new URL(request.url);
  const days = Math.min(parseInt(searchParams.get('days') || '30'), 365);

  const now = Date.now();
  const cutoff = new Date(now - days * 86400 * 1000);

  try {
    const createdPipeline = [
      { $project: { firstSeen: coerceDateExpr({ $ifNull: ['$first_scraped_at', '$processed_at'] }) } },
      { $match: { firstSeen: { $gte: cutoff } } },
      {
        $group: {
          _id: { $dateToString: { format: '%Y-%m-%d', date: '$firstSeen' } },
          count: { $sum: 1 }
        }
      },
      { $sort: { _id: 1 } }
    ];

    const takenPipeline = [
      { $match: { listing_status: 'taken', taken_at: { $gte: cutoff } } },
      {
        $group: {
          _id: { $dateToString: { format: '%Y-%m-%d', date: '$taken_at' } },
          count: { $sum: 1 }
        }
      },
      { $sort: { _id: 1 } }
    ];

    const [created, taken] = await Promise.all([
      db.collection('listings').aggregate(createdPipeline).toArray(),
      db.collection('listings').aggregate(takenPipeline).toArray()
    ]);

    return NextResponse.json({
      created: created.map(c => ({ date: c._id, count: c.count })),
      taken: taken.map(t => ({ date: t._id, count: t.count }))
    }, { headers: privateHeaders });
  } catch (err) {
    console.error('[/api/stats/timeline]', err);
    return NextResponse.json({ error: 'Database error' }, { status: 500 });
  }
}