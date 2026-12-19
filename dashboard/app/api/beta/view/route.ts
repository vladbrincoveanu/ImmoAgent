import type { NextRequest } from 'next/server';
import { getDb } from '@/lib/mongodb';
import { accountRequest, adminMarker } from '@/lib/user';
import { error } from '@/lib/mcp/access';
import { campaign, count, limited, platformAddress } from '@/lib/mcp/demand';
import { offerEvent, recordOffer } from '@/lib/mcp/offer-reach';

const event = offerEvent.or(campaign); // Older open tabs send only a campaign source.
const noContent = () => new Response(null, { status: 204 });

export async function POST(req: NextRequest) {
  if (!accountRequest(req)) return error(403, 'Invalid origin');
  const parsed = event.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return error(400, 'Invalid offer event');
  const data = parsed.data;
  const agent = req.headers.get('user-agent') || '';
  const local = !process.env.VERCEL && /^mongodb:\/\/(localhost|127\.0\.0\.1)(:\d+)?(\/|$)/.test(process.env.MONGODB_URI || '');
  if (!local && (process.env.VERCEL_ENV !== 'production' || !agent ||
    /bot|spider|crawl|headless|lighthouse|prerender|preview|curl|wget|python-requests/i.test(agent))) return noContent();
  if (/^(analytics_check|internal|ops_check|launch_check)([_-]|$)/i.test(data.source)) return noContent();
  const address = local ? 'localhost' : platformAddress(req);
  if (!address) return noContent();
  const db = getDb();
  if (!db) return error(503, 'Unavailable');
  const counter = 'event' in data ? data.event : 'view';
  if (await limited(db, req, counter, 60) || await adminMarker(db, req.cookies)) return noContent();
  // Preserve the existing campaign totals without mixing historical displays into unique reach.
  if (!('event' in data) || (data.event === 'view' && data.action !== 'explore')) await count(db, data.source, 'views');
  if ('event' in data) await recordOffer(db, address, agent, data);
  return noContent();
}
