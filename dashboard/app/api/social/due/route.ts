import { getDb } from '@/lib/mongodb';
import { maintainInstagram } from '@/lib/social/accounts';
import { error, matchesSecret, privateHeaders } from '@/lib/mcp/access';
import { deliver, scheduler } from '@/lib/social/queue';

export const maxDuration = 60;

// This credential can only dispatch already approved, due posts.
export async function POST(req: Request) {
  if (!scheduler() || !matchesSecret(req.headers.get('authorization'), 'Bearer ' + process.env.SOCIAL_CRON_SECRET)) {
    return error(403, 'Scheduler access required');
  }
  const db = getDb();
  if (!db) return error(503, 'Database unavailable');
  const results = await Promise.all([deliver(db), deliver(db)]);
  try { await maintainInstagram(db); } catch { return error(502, 'Check Instagram authorization.'); }
  return Response.json({ processed: results.filter(Boolean).length }, { headers: privateHeaders });
}
