import type { NextRequest } from 'next/server';
import { measure, recordConversion } from '@/lib/search-conversions';
import { getDb } from '@/lib/mongodb';
import { monthlyEuro } from '@/lib/site';
import { error, hash, sameOrigin } from '@/lib/mcp/access';
import { limited, waitlist } from '@/lib/mcp/demand';

export async function POST(req: NextRequest) {
  if (!sameOrigin(req)) return error(403, 'Invalid origin');
  const parsed = waitlist.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return error(400, 'Enter a valid email address and a shorter message.');
  const db = getDb();
  if (!db) return error(503, 'Unavailable');
  const { email, interest, source, language } = parsed.data;
  try {
    if (await limited(db, req, 'join', 15)) return error(429, 'Please try again later.');
    const now = new Date();
    // Insert the two delivery jobs with the signup. A repeated POST must
    // never reset an in-flight or completed delivery, or email someone twice.
    const queued = { status: 'pending', attempts: 0, due: now };
    const result = await db.collection<{ _id: string }>('upgrade_requests').updateOne(
      { _id: hash('mcp/' + email) },
      { $setOnInsert: {
        reason: 'mcp_beta', source, email, interest, language, monthlyEuro, created_at: now,
        mail: { receipt: queued, owner: queued },
      } },
      { upsert: true },
    );
    if (result.upsertedCount) {
      await measure(timeout => recordConversion(db, req, { event: 'waitlist' }, { source, timeout }));
    }
    return Response.json({ ok: true });
  } catch { return error(503, 'Please try again later.'); }
}
