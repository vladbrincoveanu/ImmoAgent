import { getDb } from '@/lib/mongodb';
import { error, sameOrigin } from '@/lib/mcp/access';
import { campaign, count, limited } from '@/lib/mcp/demand';

export async function POST(req: Request) {
  if (!sameOrigin(req)) return error(403, 'Invalid origin');
  const parsed = campaign.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return error(400, 'Invalid source');
  const db = getDb();
  if (!db) return error(503, 'Unavailable');
  if (!await limited(db, req, 'view', 60)) await count(db, parsed.data.source, 'views');
  return new Response(null, { status: 204 });
}
