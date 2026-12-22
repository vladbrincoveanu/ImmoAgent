import { conversionReport } from '@/lib/search-conversions';
import type { NextRequest } from 'next/server';
import { getDb } from '@/lib/mongodb';
import { adminMarker } from '@/lib/user';
import { adminAllowed, customerSeats, error, privateHeaders, sameOrigin, seats } from '@/lib/mcp/access';
import { feedback } from '@/lib/mcp/feedback';
import { limited } from '@/lib/mcp/demand';
import { offerReport } from '@/lib/mcp/offer-reach';
import { capacity, monthlyEuro } from '@/lib/site';

export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  if (!sameOrigin(req)) return error(403, 'Invalid origin');
  const db = getDb();
  if (!db) return error(503, 'Unavailable');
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
  const leads = db.collection('upgrade_requests');
  const query = { reason: 'mcp_beta' };
  const [customers, funnel, bySource, recent, messages, offer, conversions, buyers] = await Promise.all([
    seats(db).find(customerSeats, { projection: { _id: 0, state: 1, source: 1, paid_until: 1, calls: 1, last_used: 1 } }).toArray(),
    db.collection<{ _id: string; visits?: number; views?: number; checkouts?: number }>('mcp_funnel').find().toArray(),
    leads.aggregate<{ _id: string; requests: number }>([
      { $match: query }, { $group: { _id: '$source', requests: { $sum: 1 } } },
    ]).toArray(),
    leads.find(query, { projection: { _id: 0, created_at: 1, email: 1, interest: 1, source: 1, 'mail.receipt.status': 1, 'mail.owner.status': 1 } })
      .sort({ created_at: -1 }).limit(100).toArray(),
    feedback(db).find({}, { projection: { _id: 0, created_at: 1, category: 1, message: 1, email: 1 } })
      .sort({ created_at: -1 }).limit(100).toArray(),
    offerReport(db), conversionReport(db),
    db.collection('buyer_review_interest').find({}, { projection: { _id: 0, email: 1, proposed_eur: 1, created_at: 1 } })
      .sort({ created_at: 1 }).limit(100).toArray(),
  ]);
  const active = customers.filter(s => s.state === 'active' && s.paid_until && s.paid_until > new Date());
  const sources = [...new Set([...funnel.map(f => f._id), ...bySource.map(r => r._id), ...customers.map(c => c.source)])];
  return Response.json({
    capacity, monthlyEuro, offer, conversions, paid: active.length, used: active.filter(s => s.calls).length,
    requests: bySource.reduce((sum, r) => sum + r.requests, 0),
    views: funnel.reduce((sum, f) => sum + (f.views ?? 0), 0),
    sources: sources.map(source => {
      const f = funnel.find(f => f._id === source);
      return { source, visits: f?.visits ?? 0, views: f?.views ?? 0, requests: bySource.find(r => r._id === source)?.requests ?? 0,
        checkouts: f?.checkouts ?? 0, paid: active.filter(s => s.source === source).length };
    }), recent, feedback: messages, buyers,
  }, { headers: privateHeaders });
}
