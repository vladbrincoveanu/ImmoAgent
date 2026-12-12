import { getDb } from '@/lib/mongodb';
import { applyEvent, stripe } from '@/lib/mcp/billing';
import { error } from '@/lib/mcp/access';

export async function POST(req: Request) {
  const client = stripe();
  const db = getDb();
  if (!client || !db) return error(503, 'Billing unavailable');
  let event;
  try {
    event = client.webhooks.constructEvent(await req.text(),
      req.headers.get('stripe-signature') ?? '', process.env.STRIPE_WEBHOOK_SECRET!);
  } catch { return error(400, 'Invalid signature'); }
  try {
    await applyEvent(db, client, event);
    return Response.json({ received: true });
  } catch { return error(503, 'Retry later'); }
}
