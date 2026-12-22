import type { NextRequest } from 'next/server';
import { adminDb } from '@/lib/admin-access';
import { customerSeats, privateHeaders } from '@/lib/mcp/access';
import { activeSeat } from '@/lib/mcp/alert-access';
import { usageReport } from '@/lib/mcp/usage';
import { coerceDateExpr } from '@/lib/mongo-date';

export const dynamic = 'force-dynamic';

const DAY = 86400000;
// Each of these collections stamps created_at when the row is written.
const daily = {
  accounts: 'web_accounts', searches: 'saved_searches', alerts: 'alert_subscriptions',
  upgrades: 'upgrade_requests', feedback: 'mcp_feedback', seats: 'mcp_seats',
};

// Counts only. Never return a field that identifies a person.
export async function GET(req: NextRequest) {
  const db = await adminDb(req);
  if (db instanceof Response) return db;

  // Same UTC days as /api/admin/scan-stats.
  const now = Date.now();
  const dates = Array.from({ length: 14 }, (_, i) => new Date(now - i * DAY).toISOString().slice(0, 10));
  const cutoff = new Date(dates[13]);
  const since = (days: number) => ({ $gte: new Date(now - days * DAY) });
  const count = (name: string, filter = {}) => db.collection(name).countDocuments(filter);
  const perDay = (name: string) => db.collection(name).aggregate<{ _id: string; count: number }>([
    { $project: { created: coerceDateExpr({ $ifNull: ['$created_at', null] }) } },
    { $match: { created: { $gte: cutoff } } },
    { $group: { _id: { $dateToString: { format: '%Y-%m-%d', date: '$created' } }, count: { $sum: 1 } } },
  ]).toArray();

  const keys = Object.keys(daily) as (keyof typeof daily)[];
  // The database deletes expired rows up to a minute late, so do not count them.
  const live = { $gt: new Date(now) };
  const [created, calls, [accounts, signedIn24h, signedIn7d, signedIn30d, searches, alerts, upgrades, feedback, seats,
    seatsPaid, seatsUsed7d, previews, quotes, orders, saved, passes], traffic] = await Promise.all([
    Promise.all(keys.map(key => perDay(daily[key]))),
    db.collection('mcp_seats').aggregate<{ calls: number }>([{ $group: { _id: null, calls: { $sum: '$calls' } } }]).toArray(),
    Promise.all([
      count('web_accounts'),
      count('web_accounts', { last_sign_in: since(1) }),
      count('web_accounts', { last_sign_in: since(7) }),
      count('web_accounts', { last_sign_in: since(30) }),
      count('saved_searches'),
      count('alert_subscriptions'),
      count('upgrade_requests'),
      count('mcp_feedback'),
      count('mcp_seats'),
      // Paid as in /api/admin/demand: the free profile seat is not a customer.
      count('mcp_seats', { ...customerSeats, ...activeSeat() }),
      count('mcp_seats', { last_used: since(7) }),
      count('shortlist_previews', { expires: live }),
      count('shortlist_quotes', { expires: live }),
      count('shortlist_orders'),
      count('shortlist_saved'),
      count('market_passes', { expires_at: live }),
    ]),
    usageReport(db, dates[13]),
  ]);

  return Response.json({
    ...traffic,
    days: dates.map(date => ({
      date,
      counts: Object.fromEntries(keys.map((key, i) => [key, created[i].find(row => row._id === date)?.count ?? 0])),
    })),
    totals: { accounts, signedIn24h, signedIn7d, signedIn30d, searches, alerts, upgrades, feedback, seats, seatsPaid, seatsUsed7d,
      calls: calls[0]?.calls ?? 0, previews, quotes, orders, saved, passes },
  }, { headers: privateHeaders });
}
