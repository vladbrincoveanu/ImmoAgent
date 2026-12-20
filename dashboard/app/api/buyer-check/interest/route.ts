import { z } from 'zod';
import { reviewPrice } from '@/lib/buyer-check';
import { getDb } from '@/lib/mongodb';
import { error, hash, privateHeaders, sameOrigin } from '@/lib/mcp/access';
import { limited } from '@/lib/mcp/demand';

const interest = z.strictObject({
  email: z.string().trim().toLowerCase().max(254).email(),
  owner_occupier: z.literal(true), viewed: z.literal(true), documents: z.literal(true),
  offer_soon: z.literal(true), contact: z.literal(true),
});

export async function POST(req: Request) {
  if (!sameOrigin(req)) return error(403, 'Invalid origin');
  if (req.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== 'application/json') {
    return error(415, 'Use application/json.');
  }
  const input = interest.safeParse(await req.json().catch(() => null));
  if (!input.success) return error(400, 'Check your email and confirm the requirements.');
  const db = getDb();
  if (!db) return error(503, 'Unavailable');
  try {
    if (await limited(db, req, 'buyer-interest', 10)) return error(429, 'Please try again later.');
    const leads = db.collection<{ _id: string }>('buyer_review_interest');
    // No listing, financial inputs, documents, mail jobs or checkout. One place per email.
    await leads.updateOne({ _id: hash('buyer-review/' + input.data.email) }, { $setOnInsert: {
      ...input.data, proposed_eur: reviewPrice, created_at: new Date(),
    } }, { upsert: true });
    return Response.json({ ok: true }, { headers: privateHeaders });
  } catch { return error(503, 'Could not register your interest. Please try again.'); }
}
