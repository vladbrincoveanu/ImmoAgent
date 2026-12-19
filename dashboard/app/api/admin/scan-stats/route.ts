import type { NextRequest } from 'next/server';
import { getDb } from '@/lib/mongodb';
import { adminMarker } from '@/lib/user';
import { adminAllowed, error, privateHeaders, sameOrigin } from '@/lib/mcp/access';
import { limited } from '@/lib/mcp/demand';
import { coerceDateExpr } from '@/lib/mongo-date';

export const dynamic = 'force-dynamic';

const DAY = 86400000;
const source = { $ifNull: ['$source_enum', { $ifNull: ['$source', 'Unknown'] }] };
const dayOf = (date: string) => ({ $dateToString: { format: '%Y-%m-%d', date } });

export async function GET(req: NextRequest) {
  if (!sameOrigin(req)) return error(403, 'Invalid origin');
  const db = getDb();
  if (!db) return error(503, 'Unavailable');
  // Same checks, in the same order, as /api/admin/demand.
  if (await limited(db, req, 'admin', 20)) return error(429, 'Please try again later.');
  if (req.headers.has('authorization')) {
    if (!adminAllowed(req)) return error(401, 'Invalid admin password');
  } else {
    const marker = await adminMarker(db, req.cookies);
    if (!marker) return error(401, 'Admin access required');
    if (req.headers.has('X-Immo-Profile') && req.headers.get('X-Immo-Profile') !== marker) {
      return error(403, 'Session changed');
    }
  }

  // Same UTC days and fields as /api/stats/timeline, so both reports agree.
  const now = Date.now();
  const dates = Array.from({ length: 14 }, (_, i) => new Date(now - i * DAY).toISOString().slice(0, 10));
  const cutoff = new Date(dates[13]);
  const listings = db.collection('listings');
  const [created, taken, runs, backlog] = await Promise.all([
    listings.aggregate<{ _id: { day: string; source: string }; count: number }>([
      { $project: { source, firstSeen: coerceDateExpr({ $ifNull: ['$first_scraped_at', '$processed_at'] }) } },
      { $match: { firstSeen: { $gte: cutoff } } },
      { $group: { _id: { day: dayOf('$firstSeen'), source: '$source' }, count: { $sum: 1 } } },
    ]).toArray(),
    listings.aggregate<{ _id: { day: string; source: string }; count: number }>([
      { $match: { listing_status: 'taken', taken_at: { $gte: cutoff } } },
      { $group: { _id: { day: dayOf('$taken_at'), source }, count: { $sum: 1 } } },
    ]).toArray(),
    db.collection('scan_runs').find({}, { projection: { _id: 0, started_at: 1, finished_at: 1, kind: 1, ok: 1,
      error: 1, new: 1, updated: 1, publishers: 1 } }).sort({ started_at: -1 }).limit(20).toArray(),
    // Active as in /api/stats/taken. The re-check job skips private transfers,
    // which have their own verifier, so they are not part of its backlog.
    listings.aggregate<{ _id: string; active: number; checked: number; never: number; oldest: Date | null }>([
      { $match: { listing_status: { $ne: 'taken' }, url_is_valid: { $ne: false },
        purchase_reserved: { $ne: true }, coop_kind: { $ne: 'private_transfer' } } },
      { $project: { source, checked: coerceDateExpr({ $ifNull: ['$availability_checked_at', null] }) } },
      { $group: { _id: '$source', active: { $sum: 1 },
        checked: { $sum: { $cond: [{ $gte: ['$checked', new Date(now - DAY)] }, 1, 0] } },
        never: { $sum: { $cond: [{ $eq: ['$checked', null] }, 1, 0] } },
        oldest: { $min: '$checked' } } },
      { $sort: { _id: 1 } },
    ]).toArray(),
  ]);

  return Response.json({
    days: dates.map(date => {
      const publishers: Record<string, { new: number; removed: number }> = {};
      const totals = { new: 0, removed: 0 };
      for (const [rows, key] of [[created, 'new'], [taken, 'removed']] as const) {
        for (const row of rows) if (row._id.day === date) {
          (publishers[row._id.source] ??= { new: 0, removed: 0 })[key] = row.count;
          totals[key] += row.count;
        }
      }
      return { date, publishers, ...totals };
    }),
    runs,
    backlog: backlog.map(({ _id, ...row }) => ({ publisher: _id, ...row })),
  }, { headers: privateHeaders });
}
