import { getDb } from '@/lib/mongodb';
import { monthlyEuro } from '@/lib/site';
import { error, hash, sameOrigin } from '@/lib/mcp/access';
import { limited, waitlist } from '@/lib/mcp/demand';

export async function POST(req: Request) {
  if (!sameOrigin(req)) return error(403, 'Invalid origin');
  const parsed = waitlist.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return error(400, 'Enter a valid email address and a shorter message.');
  const db = getDb();
  if (!db) return error(503, 'Unavailable');
  const { email, interest, source } = parsed.data;
  try {
    if (await limited(db, req, 'join', 15)) return error(429, 'Please try again later.');
    await db.collection<{ _id: string }>('upgrade_requests').updateOne(
      { _id: hash('mcp/' + email) },
      { $setOnInsert: { reason: 'mcp_beta', source, email, interest, monthlyEuro, created_at: new Date() } },
      { upsert: true },
    );
    return Response.json({ ok: true });
  } catch { return error(503, 'Please try again later.'); }
}
